// ── Monaco Editor Setup with AMD ASM Language ──

// Core editor plus its standard contributions (hover, suggest, find widget,
// context menu, command palette, ...) without the ~90 bundled languages and the
// TS/CSS/HTML/JSON language services (and their workers) that the
// 'monaco-editor' package root pulls in. Only the custom 'amdasm' language is used.
import 'monaco-editor/esm/vs/editor/edcore.main.js';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import { getAllMnemonics, getAllOpcodes, lookupByMnemonic, rateName } from '../isa/opcodes';
import { InstructionFormat } from '../isa/types';
import { checkLine, encodingOptions } from '../assembler/operand-edit';
import { registerAt } from './register-hover';

// Only the base editor worker is needed (no language-service workers).
self.MonacoEnvironment = {
  getWorker(_: unknown, _label: string) {
    return new Worker(
      new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url),
      { type: 'module' },
    );
  },
};

const LANG_ID = 'amdasm';
let registered = false;

/** Where a model's hovers get register values from, and whether the hover last shown was of one. */
interface RegisterValues {
  describe: (register: string) => string | null;
  shown: boolean;
}
const registerValues = new WeakMap<monaco.editor.ITextModel, RegisterValues>();

function registerLanguage(): void {
  if (registered) return;
  registered = true;

  const mnemonics = getAllMnemonics();
  const allOps = getAllOpcodes();

  // Categorize mnemonics by instruction type for color coding
  const valuMnemonics: string[] = [];
  const saluMnemonics: string[] = [];
  const soppMnemonics: string[] = [];
  const vmemMnemonics: string[] = [];
  const smemMnemonics: string[] = [];
  const dsMnemonics: string[] = [];

  for (const op of allOps) {
    switch (op.format) {
      case InstructionFormat.VOP1:
      case InstructionFormat.VOP2:
      case InstructionFormat.VOP3:
      case InstructionFormat.VOP3P:
      case InstructionFormat.VOPC:
        valuMnemonics.push(op.mnemonic);
        break;
      case InstructionFormat.SOP1:
      case InstructionFormat.SOP2:
      case InstructionFormat.SOPC:
      case InstructionFormat.SOPK:
        saluMnemonics.push(op.mnemonic);
        break;
      case InstructionFormat.SOPP:
        soppMnemonics.push(op.mnemonic);
        break;
      case InstructionFormat.MUBUF:
      case InstructionFormat.MTBUF:
      case InstructionFormat.MIMG:
        vmemMnemonics.push(op.mnemonic);
        break;
      case InstructionFormat.SMEM:
        smemMnemonics.push(op.mnemonic);
        break;
      case InstructionFormat.DS:
        dsMnemonics.push(op.mnemonic);
        break;
    }
  }

  monaco.languages.register({ id: LANG_ID });

  // Mirrors the assembler's lexer (special registers, modifiers and SDWA/waitcnt words)
  const specialRegs = [
    'exec', 'exec_lo', 'exec_hi', 'vcc', 'vcc_lo', 'vcc_hi', 'm0', 'null',
    'scc', 'vccz', 'execz', 'src_scc', 'src_vccz', 'src_execz',
  ];
  const modifiers = [
    'abs', 'neg', 'sext', 'clamp', 'gds', 'row_mirror', 'row_half_mirror', 'bound_ctrl', 'fi',
    'src0_sext', 'src1_sext', 'mul', 'div', 'offset', 'offset0', 'offset1',
    'row_shl', 'row_shr', 'row_ror', 'row_share', 'row_xmask', 'row_mask', 'bank_mask',
    'dst_sel', 'dst_unused', 'src0_sel', 'src1_sel',
    'quad_perm', 'dpp8', 'op_sel', 'op_sel_hi', 'neg_lo', 'neg_hi',
    'vmcnt', 'expcnt', 'lgkmcnt',
  ];
  const sdwaWords = ['BYTE_0', 'BYTE_1', 'BYTE_2', 'BYTE_3', 'WORD_0', 'WORD_1', 'DWORD',
    'UNUSED_PAD', 'UNUSED_SEXT', 'UNUSED_PRESERVE'];

  monaco.languages.setMonarchTokensProvider(LANG_ID, {
    valu: valuMnemonics,
    salu: saluMnemonics,
    sopp: soppMnemonics,
    vmem: vmemMnemonics,
    smem: smemMnemonics,
    ds: dsMnemonics,
    specialRegs,
    modifiers,
    sdwaWords: [...sdwaWords, ...sdwaWords.map(w => w.toLowerCase())],
    tokenizer: {
      root: [
        // Comments
        [/(;|\/\/).*$/, 'comment'],
        // Label definitions ("loop:"), but not modifiers such as row_shr:1
        [/[A-Za-z_.][\w.$]*:(?![\w[])/, 'type.label'],
        // Hex numbers
        [/-?0[xX][0-9a-fA-F]+/, 'number.hex'],
        // Float numbers
        [/-?(\d+\.\d*|\.\d+)([eE][-+]?\d+)?|-?\d+[eE][-+]?\d+/, 'number.float'],
        // Integer numbers
        [/-?\d+/, 'number'],
        // Registers v0-v255, s0-s105, ttmp0-15 and ranges such as v[0:1]
        [/\b(?:[vs]|ttmp)\[\d+:\d+\]/, 'register'],
        [/\b(?:[vs]|ttmp)\d+\b/, 'register'],
        // Mnemonics / identifiers — classify by category
        [/[A-Za-z_.][\w.$]*/, {
          cases: {
            '@valu': 'keyword.valu',
            '@salu': 'keyword.salu',
            '@sopp': 'keyword.sopp',
            '@vmem': 'keyword.vmem',
            '@smem': 'keyword.smem',
            '@ds': 'keyword.ds',
            '@specialRegs': 'register',
            '@modifiers': 'keyword.modifier',
            '@sdwaWords': 'constant',
            '@default': 'identifier',
          },
        }],
        // Commas
        [/,/, 'delimiter.comma'],
        // Whitespace
        [/\s+/, 'white'],
      ],
    },
  });

  monaco.editor.defineTheme('amdasm-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword.valu', foreground: '39d353', fontStyle: 'bold' },   // Green — VALU
      { token: 'keyword.salu', foreground: '58a6ff', fontStyle: 'bold' },   // Blue — SALU
      { token: 'keyword.sopp', foreground: 'd29922', fontStyle: 'bold' },   // Yellow — SOPP
      { token: 'keyword.vmem', foreground: 'db6d28', fontStyle: 'bold' },   // Orange — VMEM
      { token: 'keyword.smem', foreground: '39c5cf', fontStyle: 'bold' },   // Cyan — SMEM
      { token: 'keyword.ds', foreground: 'f85149', fontStyle: 'bold' },     // Red — DS/LDS
      { token: 'keyword', foreground: '39d353', fontStyle: 'bold' },        // Fallback green
      { token: 'keyword.modifier', foreground: 'bc8cff' },                  // Purple — modifiers
      { token: 'type.label', foreground: 'f0883e' },                        // Orange — labels
      { token: 'constant', foreground: 'a5d6ff' },                          // SDWA selectors
      { token: 'register', foreground: '39c5cf' },
      { token: 'number', foreground: 'd29922' },
      { token: 'number.hex', foreground: 'd29922' },
      { token: 'number.float', foreground: 'd29922' },
      { token: 'comment', foreground: '484f58', fontStyle: 'italic' },
      { token: 'delimiter.comma', foreground: '8b949e' },
      { token: 'identifier', foreground: 'e6edf3' },
    ],
    colors: {
      'editor.background': '#0d1117',
      'editor.foreground': '#e6edf3',
      'editor.lineHighlightBackground': '#161b2280',
      'editor.selectionBackground': '#264f7844',
      'editorLineNumber.foreground': '#484f58',
      'editorLineNumber.activeForeground': '#8b949e',
      'editorCursor.foreground': '#58a6ff',
      'editorGutter.background': '#0d1117',
    },
  });

  monaco.languages.registerCompletionItemProvider(LANG_ID, {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };

      const suggestions: monaco.languages.CompletionItem[] = [];

      for (const m of mnemonics) {
        const info = lookupByMnemonic(m);
        suggestions.push({
          label: m,
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: m,
          detail: info?.syntax,
          documentation: info?.description,
          range,
        });
      }

      // Register suggestions
      for (let i = 0; i < 16; i++) {
        suggestions.push({
          label: `v${i}`,
          kind: monaco.languages.CompletionItemKind.Variable,
          insertText: `v${i}`,
          range,
        });
      }
      for (let i = 0; i < 8; i++) {
        suggestions.push({
          label: `s${i}`,
          kind: monaco.languages.CompletionItemKind.Variable,
          insertText: `s${i}`,
          range,
        });
      }

      return { suggestions };
    },
  });

  // Hover tooltips for instructions
  monaco.languages.registerHoverProvider(LANG_ID, {
    provideHover(model, position) {
      // While debugging, a register shows what it holds
      const values = registerValues.get(model);
      if (values) {
        values.shown = false;
        const register = registerAt(model.getLineContent(position.lineNumber), position.column);
        const value = register && values.describe(register.name);
        if (register && value) {
          values.shown = true;
          return {
            range: new monaco.Range(position.lineNumber, register.start, position.lineNumber, register.end),
            contents: [{ value }],
          };
        }
      }

      const word = model.getWordAtPosition(position);
      if (!word) return null;

      const info = lookupByMnemonic(word.word) ?? lookupByMnemonic(word.word.replace(/_(e32|e64|dpp|sdwa)$/, ''));
      if (info) {
        const contents: monaco.IMarkdownString[] = [
          { value: `**${info.mnemonic}** — ${info.format} (opcode 0x${info.opcode.toString(16).padStart(2, '0')})` },
          { value: '```\n' + info.syntax + '\n```' },
          { value: info.description },
        ];
        if (info.cycles) contents.push({ value: `${rateName(info.cycles)}: ${info.cycles} cycles, where most instructions take 1.` });
        // On the mnemonic of a VOP1, VOP2 or VOPC instruction: the other encodings it can switch to
        const lineText = model.getLineContent(position.lineNumber);
        if (checkLine(lineText).instr?.spans?.mnemonic?.start === word.startColumn) {
          const others = (encodingOptions(lineText) ?? []).filter(o => !o.current && o.line !== undefined).map(o => o.label);
          if (others.length) {
            const list = others.length > 1 ? `${others.slice(0, -1).join(', ')} or ${others[others.length - 1]}` : others[0];
            contents.push({ value: `Can also be encoded as ${list}: switch with the Encoding buttons in Instruction Info.` });
          }
        }
        return {
          range: new monaco.Range(
            position.lineNumber, word.startColumn,
            position.lineNumber, word.endColumn,
          ),
          contents,
        };
      }

      // Register hover
      const lower = word.word.toLowerCase();
      const vMatch = lower.match(/^v(\d+)$/);
      if (vMatch) {
        const idx = parseInt(vMatch[1], 10);
        return {
          range: new monaco.Range(
            position.lineNumber, word.startColumn,
            position.lineNumber, word.endColumn,
          ),
          contents: [
            { value: `**v${idx}** — Vector General Purpose Register` },
            { value: `32-lane VGPR. Each lane holds an independent 32-bit float/int value.\nUsable as a destination or any source; the 32-bit VOP2/VOPC forms need a VGPR as their second source (vsrc1).` },
          ],
        };
      }

      const sMatch = lower.match(/^s(\d+)$/);
      if (sMatch) {
        const idx = parseInt(sMatch[1], 10);
        return {
          range: new monaco.Range(
            position.lineNumber, word.startColumn,
            position.lineNumber, word.endColumn,
          ),
          contents: [
            { value: `**s${idx}** — Scalar General Purpose Register` },
            { value: `Scalar register shared across all 32 lanes.\nIn vector instructions it can be src0 of the 32-bit forms, any VOP3 source, or the lane-mask destination of compares, carry-outs and v_readlane_b32. At most two different scalar values (SGPRs or a literal) per vector instruction.` },
          ],
        };
      }

      return null;
    },
  });
}

export class AsmEditor {
  private editor: monaco.editor.IStandaloneCodeEditor;
  private decorations: monaco.editor.IEditorDecorationsCollection;
  private flashDecorations: monaco.editor.IEditorDecorationsCollection;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement) {
    registerLanguage();

    this.editor = monaco.editor.create(container, {
      value: '; Write your AMD assembly here\n',
      language: LANG_ID,
      theme: 'amdasm-dark',
      fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Consolas', monospace",
      fontSize: 13,
      lineHeight: 20,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'line',
      automaticLayout: true,
      padding: { top: 8 },
      tabSize: 2,
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      scrollbar: {
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
      },
    });

    this.decorations = this.editor.createDecorationsCollection([]);
    this.flashDecorations = this.editor.createDecorationsCollection([]);
  }

  getSource(): string {
    return this.editor.getValue();
  }

  setSource(source: string): void {
    this.editor.setValue(source);
  }

  /** Hovering a register shows `describe`'s markdown for it, whenever that isn't null. */
  setRegisterValues(describe: (register: string) => string | null): void {
    const model = this.editor.getModel();
    if (model) registerValues.set(model, { describe, shown: false });
  }

  /** Close a hover showing register values, which the registers have changed since. */
  hideRegisterValues(): void {
    const model = this.editor.getModel();
    const values = model && registerValues.get(model);
    if (!values?.shown) return;
    values.shown = false;
    this.editor.trigger('registers', 'editor.action.hideHover', null);
  }

  /**
   * Replace columns [startColumn, endColumn) of a line as one undoable edit and briefly highlight the new text.
   * Nothing changes (and false is returned) if the line no longer reads `expected`.
   */
  replaceInLine(line: number, startColumn: number, endColumn: number, text: string, expected: string): boolean {
    const model = this.editor.getModel();
    if (!model || line < 1 || line > model.getLineCount() || model.getLineContent(line) !== expected) return false;
    this.editor.pushUndoStop();
    this.editor.executeEdits('instruction-info', [{ range: new monaco.Range(line, startColumn, line, endColumn), text }]);
    this.editor.pushUndoStop();

    this.flashDecorations.set([{
      range: new monaco.Range(line, startColumn, line, startColumn + text.length),
      options: { inlineClassName: 'operand-edit-flash' },
    }]);
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.flashDecorations.clear(), 1200);
    this.editor.focus();
    return true;
  }

  highlightLine(line: number): void {
    this.decorations.set([{
      range: new monaco.Range(line, 1, line, 1),
      options: {
        isWholeLine: true,
        className: 'exec-line-highlight',
        glyphMarginClassName: 'exec-line-glyph',
      },
    }]);
    this.editor.revealLineInCenterIfOutsideViewport(line);
  }

  clearHighlight(): void {
    this.decorations.set([]);
  }

  onContentChange(callback: () => void): void {
    this.editor.onDidChangeModelContent(() => callback());
  }

  onCursorChange(callback: (line: number) => void): void {
    this.editor.onDidChangeCursorPosition((e) => {
      callback(e.position.lineNumber);
    });
  }

  getCursorLine(): number {
    return this.editor.getPosition()?.lineNumber ?? 1;
  }

  revealLine(line: number): void {
    this.editor.revealLineInCenterIfOutsideViewport(line);
    this.editor.setPosition({ lineNumber: line, column: 1 });
    this.editor.focus();
  }

  setErrors(errors: { line: number; column: number; message: string; severity?: 'error' | 'warning' }[]): void {
    const model = this.editor.getModel();
    if (!model) return;

    const markers: monaco.editor.IMarkerData[] = errors.map(e => ({
      severity: e.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
      message: e.message,
      startLineNumber: e.line,
      startColumn: e.column,
      endLineNumber: e.line,
      endColumn: e.column + 10,
    }));

    monaco.editor.setModelMarkers(model, 'amdasm', markers);
  }
}
