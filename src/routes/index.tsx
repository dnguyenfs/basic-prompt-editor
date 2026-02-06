import { createFileRoute } from '@tanstack/react-router'
import JsonView from '@uiw/react-json-view'
import CodeMirror from '@uiw/react-codemirror'
import { useCallback, useMemo, useRef, useState } from 'react'
import { StreamLanguage } from '@codemirror/language'
import { jinja2 } from '@codemirror/legacy-modes/mode/jinja2'
import { autocompletion } from '@codemirror/autocomplete'
import { linter } from '@codemirror/lint'
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
} from '@codemirror/view'
import { basicLight } from '@uiw/codemirror-theme-basic'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import type { CompletionContext } from '@codemirror/autocomplete'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'

export const Route = createFileRoute('/')({ component: App })

const object = {
  records: [
    {
      data: {
        id: `{{records[0].data.id}}`,
        row: 2,
        file: 'random.csv',
        meta: {
          column_1: `{{records[0].data.meta.column_1}}`,
          column_2: `{{records[0].data.meta.column_2}}`,
        },
        source_text: `{{records[0].data.source_text}}`,
        source_language: '{{records[0].data.source_language}}',
        target_languages: [],
      },
      columns: {
        column_1: `{{records[0].columns.column_1}}`,
        column_2: `{{records[0].columns.column_2}}`,
      },
    },
  ],
}

/**
 * Extract all `{{...}}` variable strings from an object recursively.
 */
function extractVariables(obj: unknown): Array<string> {
  const vars: Array<string> = []
  if (typeof obj === 'string') {
    const match = /^\{\{(.+)\}\}$/.exec(obj)
    if (match) vars.push(match[1].trim())
  } else if (Array.isArray(obj)) {
    obj.forEach((item) => vars.push(...extractVariables(item)))
  } else if (obj && typeof obj === 'object') {
    Object.values(obj).forEach((val) => vars.push(...extractVariables(val)))
  }
  return vars
}

function App() {
  const [code, setCode] = useState(
    `
<context_gathering>
- Search depth: very deep
- Bias strongly towards providing a correct answer
</context_gathering>

<user_input>
<PRECEDING_CONTEXT>
{% for record in preceding %}
{{ record.data.source_language}}:{{ record.data.source_text|tojson }}
{% endfor %}
</PRECEDING_CONTEXT>

<TARGET_CHUNK>
{% for record in records %}
{{ record.data.source_language}}:{{ record.data.source_text|tojson }}
{% endfor %}
</TARGET_CHUNK>
</user_input>`,
  )
  const editorRef = useRef<ReactCodeMirrorRef>(null)

  const variables = useMemo(() => extractVariables(object), [])

  /**
   * Insert a variable expression at the current cursor position in the editor.
   */
  const handleInsert = useCallback((value: string) => {
    const view = editorRef.current?.view
    if (!view) return

    const { from } = view.state.selection.main
    view.dispatch({
      changes: { from, to: from, insert: value },
      selection: { anchor: from + value.length },
    })
    view.focus()
  }, [])

  /**
   * Custom autocomplete: when the user types `{{`, suggest all available variables.
   */
  const variableCompletion = useCallback(
    (context: CompletionContext) => {
      // Match `{{` followed by optional partial variable text (cursor is between `{{` and `}}`)
      // Jinja2 mode auto-closes `}}`, so we only need to replace the text between the braces.
      const match = context.matchBefore(/\{\{[\s\w.\][|]*/)
      if (!match) return null

      const inner = match.text.slice(2).trimStart()

      return {
        from: match.from + 2, // start replacing after `{{`
        to: match.to, // replace only what's been typed so far (before the auto-closed `}}`)
        options: variables.map((v) => ({
          label: v,
          type: 'variable' as const,
          detail: 'template variable',
          boost: v.toLowerCase().startsWith(inner.toLowerCase()) ? 1 : 0,
        })),
        filter: true,
      }
    },
    [variables],
  )

  /**
   * Custom linter: flags unknown variables inside `{{ }}` blocks.
   * Skips expressions with filters (|), lookups ([ ]), or dot-access
   * that don't match any known variable.
   */
  const variableLinter = useMemo(
    () =>
      linter((view) => {
        const text = view.state.doc.toString()
        const diagnostics: Array<{
          from: number
          to: number
          severity: 'error' | 'warning'
          message: string
        }> = []

        // Match all {{ ... }} expressions (non-greedy)
        const re = /\{\{(.*?)\}\}/g
        let m
        while ((m = re.exec(text)) !== null) {
          const expr = m[1].trim()
          if (!expr) continue

          // Skip complex Jinja2 expressions (filters, method calls, etc.)
          // Only lint simple variable references like `records[0].data.id`
          if (/^[\w.[\]0-9]+$/.test(expr) && !variables.includes(expr)) {
            const from = m.index + 2 + (m[1].length - m[1].trimStart().length)
            const to = m.index + 2 + m[1].trimEnd().length
            diagnostics.push({
              from,
              to,
              severity: 'error',
              message: `Unknown variable: "${expr}"`,
            })
          }
        }
        return diagnostics
      }),
    [variables],
  )

  /**
   * Highlight XML/HTML-like tags in the Jinja2 template.
   */
  const xmlTagHighlight = useMemo(() => {
    const tagDeco = Decoration.mark({ class: 'cm-xml-tag' })
    const decorator = new MatchDecorator({
      regexp: /<\/?\w[\w-]*(?:\s[^>]*)?\/?>/g,
      decoration: () => tagDeco,
    })
    return ViewPlugin.define(
      (view) => ({
        decorations: decorator.createDeco(view),
        update(update) {
          this.decorations = decorator.updateDeco(update, this.decorations)
        },
      }),
      { decorations: (v) => v.decorations },
    )
  }, [])

  const xmlTagTheme = useMemo(
    () =>
      EditorView.baseTheme({
        '.cm-xml-tag': { color: '#E35F63' },
      }),
    [],
  )

  const extensions = useMemo(
    () => [
      StreamLanguage.define(jinja2),
      xmlTagHighlight,
      xmlTagTheme,
      autocompletion({
        override: [variableCompletion],
        activateOnTyping: true,
      }),
      variableLinter,
      EditorView.lineWrapping,
    ],
    [variableCompletion, variableLinter, xmlTagHighlight, xmlTagTheme],
  )

  return (
    <div className="w-screen h-screen">
      <ResizablePanelGroup
        className="w-screen h-screen"
        orientation="horizontal"
      >
        <ResizablePanel defaultSize={30}>
          <JsonView displayDataTypes value={object}>
            <JsonView.String
              render={(_props, { type, value }) => {
                const isVariable = /^{{.*}}$/i.test(value as string)

                if (type === 'value' && isVariable) {
                  return (
                    <button
                      onClick={() => handleInsert(value as string)}
                      className="rounded p-2 bg-slate-100 hover:bg-stone-200 cursor-pointer"
                    >
                      {value as string}
                    </button>
                  )
                }
              }}
            />
          </JsonView>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel defaultSize={70}>
          <CodeMirror
            ref={editorRef}
            className="[&>div]:h-full [&>div]:overflow-y-auto h-full"
            value={code}
            onChange={setCode}
            theme={basicLight}
            extensions={extensions}
          />
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  )
}
