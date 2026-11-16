// ── Instruction Info Panel ──
// Shows detailed info about the instruction under the cursor: its machine-code bit fields
// (taken from the real encoding), a formula with the actual operands, and opcode metadata.

import {
  AssemblyResult, DecodedInstruction, InstructionFormat, OpcodeInfo, Operand, OperandSlot, OperandType, ParsedInstruction,
  SourceSpan,
} from '../isa/types';
import { lookupByMnemonic, rateName } from '../isa/opcodes';
import { decodeBinary, describeDppCtrl, dppCtrlMeaning, encodeInstruction, planEncoding, scalarRegName, sourceFieldName } from '../isa/encoding';
import { OperandRole, operandRegCount, valuSourceCount, hasPackedModifiers, omodIgnored, vopTypes } from '../isa/operands';
import { VCC_LO } from '../isa/constants';
import {
  checkLine, editChoices, EncodingKey, EncodingOption, encodingOptions, labelsIn, lineEdit, ModifierChoices, ModifierField,
  modifierOptions, replaceSpan,
} from '../assembler/operand-edit';
import { OperandPicker } from './operand-picker';
import { ModifierPicker } from './modifier-picker';

// ── Bit-field layouts ──

/** One field of a 32-bit instruction dword, from bit `hi` down to bit `lo`. */
interface BitField {
  name: string;
  hi: number;
  lo: number;
  color: string;
  /** Display text for the field's value; `words` is the whole encoded instruction. */
  show: (value: number, words: number[]) => string;
  /** The part of the source the field encodes, which clicking the field changes. */
  slot?: OperandSlot;
  /** The modifier the field encodes, which clicking the field changes. */
  mod?: ModifierField;
  /** For a modifier bit of one source (S0 NEG, S1 SEXT, …): that source, whose switch the picker starts on. */
  source?: number;
  /** For a DPP8 lane selector: the lane. */
  lane?: number;
}

interface DwordLayout {
  label: string;
  fields: BitField[];
}

interface LayoutContext {
  info: OpcodeInfo;
  instr: ParsedInstruction;
  decoded: DecodedInstruction;
}

const COLOR = {
  encoding: '#f85149',
  op: '#58a6ff',
  dst: '#39d353',
  src0: '#bc8cff',
  src1: '#d29922',
  src2: '#8b949e',
  abs: '#39c5cf',
  neg: '#f0883e',
  modifier: '#db6d28',
  select: '#a371f7',
  reserved: '#6e7681',
};

const SDWA_SEL = ['BYTE_0', 'BYTE_1', 'BYTE_2', 'BYTE_3', 'WORD_0', 'WORD_1', 'DWORD', '7'];
const SDWA_UNUSED = ['PAD', 'SEXT', 'PRESERVE', '3'];
const OMOD = ['none', '×2', '×4', '÷2'];

function hexVal(v: number, pad = 2): string {
  return '0x' + (v >>> 0).toString(16).padStart(pad, '0').toUpperCase();
}

function field(
  name: string, hi: number, lo: number, color: string, show: BitField['show'] = v => String(v), slot?: OperandSlot,
): BitField {
  return { name, hi, lo, color, show, slot };
}

/** A modifier field (CLAMP, OMOD, OP_SEL, ROW_MASK, DST_SEL, …). */
function modField(name: string, hi: number, lo: number, color: string, show: BitField['show'], mod: ModifierField): BitField {
  return { ...field(name, hi, lo, color, show), mod };
}

/** A one-bit modifier of one source in a DPP16 or SDWA dword (S0 ABS, S1 NEG, S0 SEXT, …). */
function sourceModField(name: string, bit: number, color: string, mod: ModifierField, source: number): BitField {
  return { ...field(name, bit, bit, color), mod, source };
}

/** What each modifier field does, shown at the top of its picker. */
const MODIFIER_INTRO: Record<ModifierField, string> = {
  clamp: 'Clamp the result (on the devkit\'s GPU, OMOD then does nothing)',
  omod: 'Output modifier: scale an f32 result. The devkit\'s GPU does so only in VOP3, without CLAMP',
  op_sel: 'Which 16-bit half each operand uses: hi reads the high half of a source, or writes the high half of the destination',
  op_sel_hi: 'Which half of each source feeds the high half of the result',
  abs: 'Take the absolute value of a source (before NEG)',
  neg: 'Negate a source (after ABS)',
  neg_hi: 'Negate the half of each source that feeds the high half of the result',
  row_mask: 'Which rows of 16 lanes are written (a wave32 has rows 0 and 1)',
  bank_mask: 'Which banks of 4 lanes in each row are written',
  bound_ctrl: 'What a lane gets when the lane it reads is outside its row, or inactive',
  fi: 'Fetch inactive: whether lanes that are inactive can be read',
  dpp8: 'Which lane of its group of 8 this lane reads',
  src0_sel: 'Which part of SRC0 is read (zero-extended, or sign-extended with SEXT)',
  src1_sel: 'Which part of SRC1 is read (zero-extended, or sign-extended with SEXT)',
  dst_sel: 'Which part of VDST the result is written to',
  dst_unused: 'What happens to the bits of VDST outside DST_SEL',
  sext: 'Sign-extend the part of a source that SRC0_SEL / SRC1_SEL picks (integer operations)',
};
/** Picker titles, which cover a whole modifier (S0 NEG and S1 NEG both open NEG). */
const MODIFIER_TITLE: Record<ModifierField, string> = {
  clamp: 'CLAMP', omod: 'OMOD', op_sel: 'OP_SEL', op_sel_hi: 'OP_SEL_HI', abs: 'ABS', neg: 'NEG', neg_hi: 'NEG_HI',
  row_mask: 'ROW_MASK', bank_mask: 'BANK_MASK', bound_ctrl: 'BOUND_CTRL', fi: 'FI', dpp8: 'SEL',
  src0_sel: 'SRC0_SEL', src1_sel: 'SRC1_SEL', dst_sel: 'DST_SEL', dst_unused: 'DST_UNUSED', sext: 'SEXT',
};
const PERMLANE_OP_SEL_INTRO = 'v_permlane16_b32 and v_permlanex16_b32 keep their FI and BOUND_CTRL flags in OP_SEL';
/** v_fma_mix* reads each source as an f32, or as an f16 half, and NEG_HI is its abs. */
const MIX_INTRO: Partial<Record<ModifierField, string>> = {
  op_sel: 'Which half of each f16 source is read',
  op_sel_hi: 'Whether each source is an f32, or an f16 whose half OP_SEL picks',
  neg: 'Negate a source (after NEG_HI)',
  neg_hi: 'Take the absolute value of a source: for v_fma_mix, NEG_HI is abs',
};

/** What a modifier field does for this instruction (`lane` is the lane of a DPP8 selector). */
function modifierIntro(mod: ModifierField, info: OpcodeInfo, lane = 0): string {
  const m = info.mnemonic;
  if (mod === 'dpp8') return `Which lane of its group of 8 lane ${lane} reads (for lanes ${lane}, ${lane + 8}, ${lane + 16} and ${lane + 24} of the wave)`;
  if (mod === 'op_sel' && (m === 'v_permlane16_b32' || m === 'v_permlanex16_b32')) return PERMLANE_OP_SEL_INTRO;
  if (info.format !== InstructionFormat.VOP3P || mod === 'clamp') return MODIFIER_INTRO[mod];
  if (m.startsWith('v_fma_mix')) return MIX_INTRO[mod] ?? MODIFIER_INTRO[mod];
  // Packed math works on two halves; the dot products multiply two pairs
  const [first, second] = info.dot ? ['the first product', 'the second product'] : ['the low half of the result', 'the high half of the result'];
  const f32Src2 = info.dot === 'f16';
  switch (mod) {
    case 'op_sel': return `Which half of each source feeds ${first}`;
    case 'op_sel_hi': return `Which half of each source feeds ${second}`;
    case 'neg': return `neg_lo: negate the half of each source that feeds ${first}${f32Src2 ? ' (src2, an f32, is negated)' : ''}`;
    default: return `neg_hi: negate the half of each source that feeds ${second}${f32Src2 ? ' (src2, an f32, takes its absolute value)' : ''}`;
  }
}

/** Fixed encoding bits that identify the format. */
const fixed = (hi: number, lo: number): BitField => field('ENC', hi, lo, COLOR.encoding, v => hexVal(v, 1));
const reserved = (hi: number, lo: number): BitField => field('', hi, lo, COLOR.reserved, () => '—');
const binary = (n: number) => (v: number) => v.toString(2).padStart(n, '0');
const opField = (hi: number, lo: number, ctx: LayoutContext): BitField =>
  field('OP', hi, lo, COLOR.op, () => ctx.info.mnemonic, 'mnemonic');

function vgprName(v: number, count = 1): string {
  return count > 1 ? `v[${v}:${v + count - 1}]` : `v${v}`;
}

function regWidth(ctx: LayoutContext, role: OperandRole): number {
  return operandRegCount(ctx.info, role);
}

/** A 9-bit VALU or 8-bit SALU source field. */
function sourceName(v: number, count: number): string {
  if (v >= 256) return vgprName(v - 256, count);
  if (v <= 127) return scalarRegName(v, count > 1 ? 64 : 32);
  return sourceFieldName(v);
}

function valuSource(ctx: LayoutContext, index: 0 | 1 | 2): BitField['show'] {
  const role = (['src0', 'src1', 'src2'] as const)[index];
  if (index >= valuSourceCount(ctx.info)) return () => '—';
  return v => sourceName(v, regWidth(ctx, role));
}

/** The VDST field holds an SGPR for scalar results (v_readlane, VOP3 compares, …). */
function vdst(ctx: LayoutContext): BitField['show'] {
  if (ctx.instr.dst.type !== OperandType.VGPR) return v => scalarRegName(v);
  return v => vgprName(v, regWidth(ctx, 'dst'));
}

function scalarDst(ctx: LayoutContext): BitField['show'] {
  return v => scalarRegName(v, regWidth(ctx, 'dst') > 1 ? 64 : 32);
}

function scalarSrc(ctx: LayoutContext, role: OperandRole): BitField['show'] {
  return v => sourceName(v, regWidth(ctx, role));
}

/** VSRC1 of a 32-bit VALU encoding (a register pair for 64-bit compares); with SDWA its S1 bit makes it a scalar or constant. */
function vsrc1(ctx: LayoutContext): BitField['show'] {
  if (ctx.decoded.extra === 'SDWA') return (v, w) => ((w[1] >>> 31) & 1 ? sourceFieldName(v) : vgprName(v));
  return v => vgprName(v, regWidth(ctx, 'src1'));
}

function e32Fields(ctx: LayoutContext): BitField[] {
  // With DPP or SDWA, SRC0 holds a marker and the real source is in the extra dword; DPP8's marker says if FI is set
  const extra = ctx.decoded.extra;
  const src0Slot = extra === 'DPP16' || extra === 'DPP8' || extra === 'SDWA' ? undefined : 'src0';
  const src0 = extra === 'DPP8'
    ? modField('SRC0', 8, 0, COLOR.src0, valuSource(ctx, 0), 'fi')
    : field('SRC0', 8, 0, COLOR.src0, valuSource(ctx, 0), src0Slot);
  switch (ctx.decoded.encoding) {
    case 'VOP1':
      return [fixed(31, 25), field('VDST', 24, 17, COLOR.dst, vdst(ctx), 'dst'), opField(16, 9, ctx), src0];
    case 'VOP2':
      return [fixed(31, 31), opField(30, 25, ctx), field('VDST', 24, 17, COLOR.dst, vdst(ctx), 'dst'),
        field('VSRC1', 16, 9, COLOR.src1, vsrc1(ctx), 'src1'), src0];
    default: // VOPC
      return [fixed(31, 25), opField(24, 17, ctx), field('VSRC1', 16, 9, COLOR.src1, vsrc1(ctx), 'src1'), src0];
  }
}

function vop3SourceFields(ctx: LayoutContext, vop3p: boolean): BitField[] {
  return [
    modField('NEG', 31, 29, COLOR.neg, binary(3), 'neg'),
    vop3p ? modField('OP_SEL_HI', 28, 27, COLOR.select, binary(2), 'op_sel_hi') : modField('OMOD', 28, 27, COLOR.modifier, v => OMOD[v], 'omod'),
    field('SRC2', 26, 18, COLOR.src2, valuSource(ctx, 2), 'src2'),
    field('SRC1', 17, 9, COLOR.src1, valuSource(ctx, 1), 'src1'),
    field('SRC0', 8, 0, COLOR.src0, valuSource(ctx, 0), 'src0'),
  ];
}

function dpp16Fields(): BitField[] {
  return [
    modField('ROW_MASK', 31, 28, COLOR.select, v => hexVal(v, 1), 'row_mask'),
    modField('BANK_MASK', 27, 24, COLOR.select, v => hexVal(v, 1), 'bank_mask'),
    sourceModField('S1 ABS', 23, COLOR.abs, 'abs', 1), sourceModField('S1 NEG', 22, COLOR.neg, 'neg', 1),
    sourceModField('S0 ABS', 21, COLOR.abs, 'abs', 0), sourceModField('S0 NEG', 20, COLOR.neg, 'neg', 0),
    modField('BC', 19, 19, COLOR.modifier, v => String(v), 'bound_ctrl'), modField('FI', 18, 18, COLOR.modifier, v => String(v), 'fi'),
    reserved(17, 17),
    field('DPP_CTRL', 16, 8, COLOR.select, v => describeDppCtrl(v), 'dpp'),
    field('SRC0', 7, 0, COLOR.src0, v => vgprName(v), 'src0'),
  ];
}

function dpp8Fields(): BitField[] {
  const fields: BitField[] = [];
  for (let lane = 7; lane >= 0; lane--) {
    fields.push({ ...modField(`SEL${lane}`, 10 + lane * 3, 8 + lane * 3, COLOR.select, v => String(v), 'dpp8'), lane });
  }
  fields.push(field('SRC0', 7, 0, COLOR.src0, v => vgprName(v), 'src0'));
  return fields;
}

function sdwaFields(ctx: LayoutContext): BitField[] {
  const format = ctx.info.format;
  const sel = (v: number) => SDWA_SEL[v];
  // S0 / S1 say whether a source is a VGPR or a scalar; they follow the operand, as SD follows SDST
  const fields: BitField[] = format === InstructionFormat.VOP1 ? [reserved(31, 24)] : [
    field('S1', 31, 31, COLOR.src1), reserved(30, 30),
    sourceModField('S1 ABS', 29, COLOR.abs, 'abs', 1), sourceModField('S1 NEG', 28, COLOR.neg, 'neg', 1),
    sourceModField('S1 SEXT', 27, COLOR.modifier, 'sext', 1),
    modField('SRC1_SEL', 26, 24, COLOR.select, sel, 'src1_sel'),
  ];
  fields.push(
    field('S0', 23, 23, COLOR.src0), reserved(22, 22),
    sourceModField('S0 ABS', 21, COLOR.abs, 'abs', 0), sourceModField('S0 NEG', 20, COLOR.neg, 'neg', 0),
    sourceModField('S0 SEXT', 19, COLOR.modifier, 'sext', 0),
    modField('SRC0_SEL', 18, 16, COLOR.select, sel, 'src0_sel'),
  );
  if (format === InstructionFormat.VOPC) {
    fields.push(
      field('SD', 15, 15, COLOR.dst),
      field('SDST', 14, 8, COLOR.dst, (v, w) => ((w[1] >>> 15) & 1 ? scalarRegName(v) : 'vcc_lo'), 'sdst'),
    );
  } else {
    fields.push(
      modField('OMOD', 15, 14, COLOR.modifier, v => OMOD[v], 'omod'),
      modField('CLAMP', 13, 13, COLOR.modifier, v => String(v), 'clamp'),
      modField('DST_UNUSED', 12, 11, COLOR.select, v => SDWA_UNUSED[v], 'dst_unused'),
      modField('DST_SEL', 10, 8, COLOR.select, sel, 'dst_sel'),
    );
  }
  fields.push(field('SRC0', 7, 0, COLOR.src0, (v, w) => ((w[1] >>> 23) & 1 ? sourceFieldName(v) : vgprName(v)), 'src0'));
  return fields;
}

function sopp16(ctx: LayoutContext): BitField['show'] {
  if (ctx.info.mnemonic.includes('branch')) return v => `${(v << 16) >> 16} dwords`;
  return v => hexVal(v, 4);
}

function dsFields(ctx: LayoutContext): DwordLayout[] {
  const { instr } = ctx;
  const unused = () => '—';
  return [
    { label: 'DS', fields: [
      fixed(31, 26), opField(25, 18, ctx), field('GDS', 17, 17, COLOR.modifier), reserved(16, 16),
      field('OFFSET1', 15, 8, COLOR.src1), field('OFFSET0', 7, 0, COLOR.src1),
    ] },
    { label: 'DS', fields: [
      field('VDST', 31, 24, COLOR.dst, instr.dst.type === OperandType.VGPR ? v => vgprName(v, regWidth(ctx, 'dst')) : unused, 'dst'),
      field('DATA1', 23, 16, COLOR.src2, instr.src2 ? v => vgprName(v) : unused, 'src2'),
      field('DATA0', 15, 8, COLOR.neg, instr.src1 ? v => vgprName(v) : unused, 'src1'),
      field('ADDR', 7, 0, COLOR.src0, v => vgprName(v), 'src0'),
    ] },
  ];
}

/** Bit-field layout of every dword of an encoded instruction. */
function layoutFor(ctx: LayoutContext, words: number[]): DwordLayout[] {
  const d = ctx.decoded;
  const dwords: DwordLayout[] = [];
  const push = (label: string, fields: BitField[]) => dwords.push({ label, fields });
  const sdst = field('SDST', 22, 16, COLOR.dst, scalarDst(ctx), 'dst');
  const ssrc0 = field('SSRC0', 7, 0, COLOR.src0, scalarSrc(ctx, 'src0'), 'src0');
  const ssrc1 = field('SSRC1', 15, 8, COLOR.src1, scalarSrc(ctx, 'src1'), 'src1');
  // VOP3 compares write their lane mask through VDST
  const vop3Vdst = field('VDST', 7, 0, COLOR.dst, vdst(ctx), ctx.info.format === InstructionFormat.VOPC ? 'sdst' : 'dst');
  switch (d.encoding) {
    case 'VOP1': case 'VOP2': case 'VOPC':
      push(d.encoding, e32Fields(ctx));
      break;
    case 'VOP3A':
      push('VOP3A', [fixed(31, 26), opField(25, 16, ctx), modField('CLAMP', 15, 15, COLOR.modifier, v => String(v), 'clamp'),
        modField('OP_SEL', 14, 11, COLOR.select, binary(4), 'op_sel'), modField('ABS', 10, 8, COLOR.abs, binary(3), 'abs'), vop3Vdst]);
      push('VOP3A', vop3SourceFields(ctx, false));
      break;
    case 'VOP3B':
      push('VOP3B', [fixed(31, 26), opField(25, 16, ctx), modField('CLAMP', 15, 15, COLOR.modifier, v => String(v), 'clamp'),
        field('SDST', 14, 8, COLOR.dst, v => scalarRegName(v), 'sdst'), vop3Vdst]);
      push('VOP3B', vop3SourceFields(ctx, false));
      break;
    case 'VOP3P':
      push('VOP3P', [fixed(31, 23), opField(22, 16, ctx), modField('CLAMP', 15, 15, COLOR.modifier, v => String(v), 'clamp'),
        modField('OP_SEL_HI[2]', 14, 14, COLOR.select, v => String(v), 'op_sel_hi'), modField('OP_SEL', 13, 11, COLOR.select, binary(3), 'op_sel'),
        modField('NEG_HI', 10, 8, COLOR.neg, binary(3), 'neg_hi'), vop3Vdst]);
      push('VOP3P', vop3SourceFields(ctx, true));
      break;
    case 'SOP1':
      push('SOP1', [fixed(31, 23), sdst, opField(15, 8, ctx), ssrc0]);
      break;
    case 'SOP2':
      push('SOP2', [fixed(31, 30), opField(29, 23, ctx), sdst, ssrc1, ssrc0]);
      break;
    case 'SOPC':
      push('SOPC', [fixed(31, 23), opField(22, 16, ctx), ssrc1, ssrc0]);
      break;
    case 'SOPK':
      push('SOPK', [fixed(31, 28), opField(27, 23, ctx), sdst, field('SIMM16', 15, 0, COLOR.src0, v => hexVal(v, 4), 'simm')]);
      break;
    case 'SOPP':
      push('SOPP', [fixed(31, 23), opField(22, 16, ctx), field('SIMM16', 15, 0, COLOR.src0, sopp16(ctx), 'simm')]);
      break;
    case 'DS':
      dwords.push(...dsFields(ctx));
      break;
    default:
      return [];
  }
  if (d.extra === 'DPP16') push('DPP16', dpp16Fields());
  else if (d.extra === 'DPP8') push('DPP8', dpp8Fields());
  else if (d.extra === 'SDWA') push('SDWA', sdwaFields(ctx));
  // The trailing constant: K of v_madmk & co. or s_setreg_imm32_b32, else the first literal source
  const { instr } = ctx;
  const literalSlot: OperandSlot | undefined = instr.spans?.k ? 'k'
    : (['src0', 'src1', 'src2'] as const).find(s => instr[s]?.type === OperandType.LITERAL);
  while (dwords.length < words.length) {
    const name = ctx.info.kLiteral ? 'K' : 'LITERAL';
    push(name === 'K' ? 'K constant' : 'Literal', [field(name, 31, 0, COLOR.src1, v => hexVal(v, 8), literalSlot)]);
  }
  return dwords;
}

/** Encoding name shown in the header, e.g. "VOP3A (promoted from VOP2)" or "VOP2 + DPP16". */
function encodingName(d: DecodedInstruction, info: OpcodeInfo): string {
  if (d.extra === 'DPP16' || d.extra === 'DPP8' || d.extra === 'SDWA') return `${d.encoding} + ${d.extra}`;
  if ((d.encoding === 'VOP3A' || d.encoding === 'VOP3B') && info.format !== InstructionFormat.VOP3) {
    return `${d.encoding} (promoted from ${info.format})`;
  }
  return d.encoding;
}

/**
 * The buttons that rewrite a VOP1, VOP2 or VOPC instruction in another encoding. Each one's tip says what the
 * encoding offers, and what the line would become and lose, or why the instruction cannot be encoded so. While
 * `previewing`, VOP3's fields are on show although the line still assembles to its 32-bit encoding.
 */
function encodingSwitchHtml(options: EncodingOption[], bytes: number, previewing: boolean): string {
  const lineNow = options.find(o => o.current)?.line;
  const size = (n: number) => `${n} bytes${n !== bytes ? ` (${n > bytes ? '+' : '−'}${Math.abs(n - bytes)})` : ''}`;
  let html = `<div class="instr-info-encodings" role="group" aria-label="Encoding">` +
    `<span class="instr-info-encodings__label" aria-hidden="true">Encoding</span><div class="instr-info-encodings__buttons">`;
  for (const o of options) {
    const shown = previewing ? o.key === 'vop3' : o.current;
    const available = !o.current && o.line !== undefined;
    let head = `${o.label} · not available: ${o.error}`;
    if (o.current) head = `${o.label} · ${bytes} bytes · in use`;
    else if (o.bytes !== undefined) head = `${o.label} · ${size(o.bytes)}${o.preview ? ' once the line uses it' : ''}`;
    const tip = [head, o.detail];
    if (o.current && previewing) tip.push(`The panel is showing ${options.find(v => v.key === 'vop3')?.label}'s fields: click to show ${o.label}'s again`);
    if (available && !shown) {
      if (o.line !== lineNow) tip.push(`Click to rewrite the line as:\n${o.line!.trim()}`);
      if (o.preview) {
        tip.push(`${o.line === lineNow ? 'Click to see' : 'The panel then shows'} its fields. The line uses ${o.label} once one of them ` +
          `holds something only ${o.label} can; until then it is ${options.find(v => v.key === 'e32')?.label}.`);
      }
      if (o.dropped.length) tip.push(`This leaves out ${o.dropped.join(', ')}`);
    }
    const state = shown ? (previewing ? ' instr-info-encoding--preview' : ' instr-info-encoding--current')
      : available || o.current ? '' : ' instr-info-encoding--unavailable';
    html += `<button type="button" class="instr-info-encoding${state}" data-encoding="${o.key}" aria-pressed="${shown}"` +
      `${available || o.current ? '' : ' aria-disabled="true"'} title="${escapeHtml(tip.join('\n\n'))}">${escapeHtml(o.label)}</button>`;
  }
  return `${html}</div></div>`;
}

/** "a", "a or b", "a, b or c"; with a comma before the "or" when an item has an "and" of its own. */
function orList(items: string[]): string {
  if (items.length < 2) return items.join('');
  const comma = items.some(item => item.includes(' and ')) ? ',' : '';
  return `${items.slice(0, -1).join(', ')}${comma} or ${items[items.length - 1]}`;
}

// ── Operand text and the math formula ──

function constantText(op: Operand): string {
  const v = op.value;
  if (op.type === OperandType.INLINE_FLOAT || op.isFloat) return Number.isInteger(v) ? `${v}.0` : String(v);
  if (op.type === OperandType.LITERAL && Number.isInteger(v) && (v < -16 || v > 64)) return hexVal(v, 1);
  return String(v);
}

function operandText(op: Operand | undefined): string {
  if (!op) return '';
  const count = op.regCount ?? 1;
  let text: string;
  switch (op.type) {
    case OperandType.VGPR: text = vgprName(op.value, count); break;
    case OperandType.SGPR: text = count > 1 ? `s[${op.value}:${op.value + count - 1}]` : `s${op.value}`; break;
    case OperandType.SPECIAL: text = scalarRegName(op.value, count > 1 ? 64 : 32); break;
    default: text = constantText(op);
  }
  if (op.abs) text = `|${text}|`;
  return op.neg ? `-${text}` : text;
}

/** A description line that is a formula, e.g. "vdst = src0 + src1" or "SCC = (ssrc0 == ssrc1)". */
const FORMULA_START = /^(\{|vdst|sdst|vcc|exec|scc|lds|d\b)/i;

function formulaLineOf(info: OpcodeInfo): string | undefined {
  return info.description.split('\n').slice(1).find(l => FORMULA_START.test(l.trim()));
}

function buildFormula(info: OpcodeInfo, instr: ParsedInstruction): string {
  const formulaLine = formulaLineOf(info);
  if (!formulaLine) return '';

  const src0 = operandText(instr.src0);
  const src1 = operandText(instr.src1);
  const src2 = operandText(instr.src2);
  const names: Record<string, string> = {
    vdst: operandText(instr.dst),
    sdst: operandText(instr.sdst ?? instr.dst),
    src0, vsrc0: src0, ssrc0: src0,
    src1, vsrc1: src1, ssrc1: src1,
    src2, vsrc2: src2,
  };
  if (info.format === InstructionFormat.DS) {
    Object.assign(names, { vaddr: src0, vdata: src1, offset: String(instr.offset ?? 0) });
  }
  // "vdst[0:1]" marks a register pair; the substituted name is already a range such as v[2:3]
  let formula = formulaLine.trim().replace(/\b(vdst|sdst|v?src[0-2]|ssrc[01]|vaddr|vdata|offset)\b(\[0:1\])?/gi,
    (m, name: string) => names[name.toLowerCase()] || m);

  // Lane masks: compares write VCC unless the VOP3 / SDWA form names another SGPR;
  // VOP3 v_cndmask and carry ops read (and write) the SGPRs named in src2 / sdst
  const maskName = (op: Operand | undefined) => (op && op.value !== VCC_LO ? operandText(op) : 'VCC');
  if (info.format === InstructionFormat.VOPC) {
    formula = formula.replace(/^VCC\b/, maskName(instr.sdst));
  } else if (info.mnemonic === 'v_cndmask_b32') {
    formula = formula.replace(/\bVCC\b/, maskName(instr.src2));
  } else if (info.carry) {
    let k = 0;
    formula = formula.replace(/\bVCC\b/g, () => maskName(info.carryIn && k++ === 0 ? instr.src2 : instr.sdst));
  }

  if (instr.omod && !omodIgnored(vopTypes(info).d, planEncoding(instr, info).extra === 'SDWA', !!instr.clamp)) {
    formula += [' × 2', ' × 4', ' ÷ 2'][instr.omod - 1];
  }
  if (instr.clamp) formula = `clamp(${formula})`;
  return formula;
}

/** One-line summary of the DPP / SDWA / packed-math modifiers, or '' when there are none. */
function modifierSummary(d: DecodedInstruction, info: OpcodeInfo): string {
  if (d.extra === 'DPP16') {
    const ctrl = d.dppCtrl ?? 0;
    const masks = `row_mask:${hexVal(d.rowMask ?? 0xF, 1)} bank_mask:${hexVal(d.bankMask ?? 0xF, 1)}`;
    const flags = `${d.boundCtrl ? ' bound_ctrl:1' : ''}${d.fetchInactive ? ' fi:1' : ''}`;
    return `DPP16 ${describeDppCtrl(ctrl)} ${masks}${flags} — ${dppCtrlMeaning(ctrl)}`;
  }
  if (d.extra === 'DPP8') {
    return `DPP8 [${(d.dpp8 ?? []).join(',')}]${d.fetchInactive ? ' fi:1' : ''} — lane i reads lane sel[i mod 8] of its group of 8`;
  }
  if (d.extra === 'SDWA') {
    const sel = (v: number | undefined) => SDWA_SEL[v ?? 6];
    const parts = [`src0_sel:${sel(d.sdwaSrc0Sel)}${d.sdwaSrc0Sext ? ' (sext)' : ''}`];
    if (info.format !== InstructionFormat.VOP1) parts.push(`src1_sel:${sel(d.sdwaSrc1Sel)}${d.sdwaSrc1Sext ? ' (sext)' : ''}`);
    if (info.format !== InstructionFormat.VOPC) {
      parts.push(`dst_sel:${sel(d.sdwaDstSel)}`, `dst_unused:${SDWA_UNUSED[d.sdwaDstUnused ?? 0]}`);
    }
    return `SDWA ${parts.join(' ')}`;
  }
  if (d.encoding === 'VOP3P' && !info.mnemonic.startsWith('v_fma_mix')) {
    if (!hasPackedModifiers(info)) return '';
    const n = valuSourceCount(info);
    const list = (bits: number) => `[${Array.from({ length: n }, (_, i) => (bits >> i) & 1).join(',')}]`;
    const [first, second] = info.dot ? ['first product', 'second product'] : ['lo result', 'hi result'];
    return `op_sel:${list(d.opSel ?? 0)} (${first}) op_sel_hi:${list(d.opSelHi ?? 7)} (${second}) — 1 reads a source's hi half`;
  }
  return '';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Main class ──

const PLACEHOLDER = '<div class="instr-info-placeholder">Move cursor to an instruction to see details</div>';

/** A request from the panel to replace part of a source line. */
export interface OperandEdit {
  line: number;
  span: SourceSpan;
  text: string;
  /** The line as the panel saw it: the edit only applies while the line still reads this. */
  lineText: string;
}

/** The instruction on show, which its editable fields change. */
interface ShownInstruction {
  line: number;
  lineText: string;
  instr: ParsedInstruction;
  bytes: number;
}

export class InstructionInfo {
  private container: HTMLElement;
  private scrollable: HTMLElement;
  private bodyEl: HTMLElement;
  private toggleBtn: HTMLButtonElement;
  private collapsed = false;
  private lastSource = '';
  private lastHtml = '';
  private shown: ShownInstruction | null = null;
  private picker = new OperandPicker();
  private modPicker = new ModifierPicker();
  /** Options of the modifier fields of `modLine`, which every refresh of the panel would otherwise recompute. */
  private modLine = '';
  private modOptions = new Map<string, ModifierChoices | null>();
  /** The encodings of the instruction on `encLine`, likewise. */
  private encLine = '';
  private encOptions: EncodingOption[] | null = null;
  /** The line whose VOP3 fields are shown although nothing on it needs VOP3 yet, so it assembles to 32 bits. */
  private previewLine: number | null = null;
  /** What the panel was last asked to show, to show it again. */
  private lastResult: AssemblyResult | null = null;
  private lastCursor = 0;
  private editHandler: ((edit: OperandEdit) => void) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    this.container.classList.add('instr-info-panel');

    const header = document.createElement('div');
    header.className = 'panel__header';
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.cursor = 'pointer';

    const label = document.createElement('span');
    label.textContent = 'Instruction Info';

    this.toggleBtn = document.createElement('button');
    this.toggleBtn.className = 'binary-toggle';
    this.toggleBtn.textContent = '▼';
    this.toggleBtn.title = 'Collapse instruction info';

    header.append(label, this.toggleBtn);
    header.onclick = () => this.toggle();

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'instr-info-body';
    this.bodyEl.innerHTML = PLACEHOLDER;
    this.bodyEl.addEventListener('click', e => {
      const target = e.target as HTMLElement;
      const encoding = target.closest<HTMLElement>('.instr-info-encoding');
      if (encoding) {
        this.switchEncoding(encoding.dataset.encoding as EncodingKey, encoding);
        return;
      }
      const cell = target.closest<HTMLElement>('.instr-info-bit--editable');
      if (cell) this.openField(cell);
    });
    this.bodyEl.addEventListener('keydown', e => {
      const cell = e.target as HTMLElement;
      if ((e.key === 'Enter' || e.key === ' ') && cell.classList.contains('instr-info-bit--editable')) {
        e.preventDefault();
        this.openField(cell);
      }
    });

    this.scrollable = document.createElement('div');
    this.scrollable.className = 'panel__content';
    this.scrollable.style.padding = '0';
    this.scrollable.appendChild(this.bodyEl);

    this.container.append(header, this.scrollable);
  }

  private toggle(): void {
    this.collapsed = !this.collapsed;
    this.applyCollapsed();
  }

  private applyCollapsed(): void {
    if (this.collapsed) this.closePickers();
    this.scrollable.style.display = this.collapsed ? 'none' : '';
    this.toggleBtn.textContent = this.collapsed ? '▶' : '▼';
    this.toggleBtn.title = this.collapsed ? 'Expand instruction info' : 'Collapse instruction info';
  }

  setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.applyCollapsed();
  }

  /** Makes the operand fields editable: picking a new value asks `handler` to change the source. */
  onEdit(handler: (edit: OperandEdit) => void): void {
    this.editHandler = handler;
  }

  /**
   * Replace the panel's content. Identical content is left alone, so the fields stay in place
   * (the app refreshes the panel on every mouseup, which would otherwise swallow clicks on them).
   */
  private setBody(html: string): void {
    if (html === this.lastHtml) return;
    this.closePickers();
    this.bodyEl.innerHTML = html;
    this.lastHtml = html;
  }

  private closePickers(): void {
    this.picker.close();
    this.modPicker.close();
  }

  /** The options of a modifier field (of DPP8 lane `lane`) of the instruction on `lineText`, remembered for the line on show. */
  private modifierChoices(lineText: string, mod: ModifierField, lane = 0): ModifierChoices | null {
    if (lineText !== this.modLine) {
      this.modLine = lineText;
      this.modOptions.clear();
    }
    const key = `${mod}:${lane}`;
    if (!this.modOptions.has(key)) this.modOptions.set(key, modifierOptions(lineText, mod, lane));
    return this.modOptions.get(key)!;
  }

  /** The encodings the instruction on `lineText` can switch between, remembered for the line on show. */
  private encodingChoices(lineText: string): EncodingOption[] | null {
    if (lineText !== this.encLine) {
      this.encLine = lineText;
      this.encOptions = encodingOptions(lineText);
    }
    return this.encOptions;
  }

  /**
   * Rewrite the instruction on show in encoding `key`, if it can be encoded so. While nothing on the line needs VOP3,
   * choosing it shows its fields (and choosing the encoding in use shows that one's again).
   */
  private switchEncoding(key: EncodingKey, button: HTMLElement): void {
    const shown = this.shown;
    const handler = this.editHandler;
    if (!shown || !handler) return;
    const option = this.encodingChoices(shown.lineText)?.find(o => o.key === key);
    if (!option || option.line === undefined) return;
    const preview = option.preview ? shown.line : null;
    if (option.line === shown.lineText) {
      if (preview === this.previewLine) return;
      this.previewLine = preview;
      const focused = document.activeElement === button;
      this.closePickers();
      this.update(this.lastResult, this.lastCursor);
      if (focused) this.bodyEl.querySelector<HTMLElement>(`.instr-info-encoding[data-encoding="${key}"]`)?.focus();
      return;
    }
    this.previewLine = preview;
    const { span, text } = lineEdit(shown.lineText, option.line);
    this.closePickers();
    handler({ line: shown.line, span, text, lineText: shown.lineText });
  }

  /** Open the picker on an editable field (or close it if it is already open there). */
  private openField(cell: HTMLElement): void {
    const mod = cell.dataset.mod as ModifierField | undefined;
    if (mod) {
      const number = (v: string | undefined) => (v === undefined ? undefined : Number(v));
      this.openModifier(cell, mod, number(cell.dataset.source), number(cell.dataset.lane));
      return;
    }
    const shown = this.shown;
    const handler = this.editHandler;
    if (!shown || !handler) return;
    if (this.picker.anchor === cell) {
      this.picker.close();
      return;
    }
    const slot = cell.dataset.slot as OperandSlot;
    const span = shown.instr.spans?.[slot];
    if (!span) return;

    const { line, lineText } = shown;
    const labels = labelsIn(this.lastSource);
    this.modPicker.close();
    cell.classList.add('instr-info-bit--active');
    this.picker.open({
      anchor: cell,
      title: cell.dataset.name ?? slot,
      color: cell.dataset.color ?? COLOR.op,
      current: lineText.slice(span.start - 1, span.end - 1),
      bytes: shown.bytes,
      choices: editChoices(lineText, slot, labels),
      layout: slot === 'mnemonic' || slot === 'dpp' ? 'list' : 'grid',
      check: text => {
        const changed = replaceSpan(lineText, span, text);
        const result = checkLine(changed, labels);
        return result.words ? { line: changed, bytes: result.words.length * 4 } : { error: result.error };
      },
      apply: text => handler({ line, span, text, lineText }),
      onClose: () => cell.classList.remove('instr-info-bit--active'),
    });
  }

  /**
   * Open the modifier picker on a modifier field (or close it if it is open there), with row `focus` focused;
   * `lane` is the lane of a DPP8 selector.
   */
  private openModifier(cell: HTMLElement, mod: ModifierField, focus?: number, lane?: number): void {
    const shown = this.shown;
    const handler = this.editHandler;
    if (!shown || !handler) return;
    if (this.modPicker.anchor === cell) {
      this.modPicker.close();
      return;
    }
    const choices = this.modifierChoices(shown.lineText, mod, lane);
    const info = lookupByMnemonic(shown.instr.mnemonic);
    if (!choices || !info) return;

    const { line, lineText } = shown;
    const name = cell.dataset.name ?? mod.toUpperCase();
    const mix = info.mnemonic.startsWith('v_fma_mix');
    const permlane = info.mnemonic === 'v_permlane16_b32' || info.mnemonic === 'v_permlanex16_b32';
    // Words for a clear and a set bit: which half of an operand is used, or (v_fma_mix's op_sel_hi) its type
    const states: [string, string] | undefined = mod === 'op_sel_hi' ? (mix ? ['f32', 'f16'] : ['lo', 'hi'])
      : mod === 'op_sel' && !permlane ? ['lo', 'hi'] : undefined;
    this.picker.close();
    cell.classList.add('instr-info-bit--active');
    this.modPicker.open({
      anchor: cell,
      // A picker covers a whole modifier: S0 NEG and S1 NEG both open NEG, OP_SEL_HI[2] all of OP_SEL_HI
      title: mod === 'dpp8' ? name : MODIFIER_TITLE[mod],
      color: cell.dataset.color ?? COLOR.modifier,
      intro: modifierIntro(mod, info, lane),
      kind: choices.kind,
      options: choices.options,
      states,
      bytes: shown.bytes,
      focus,
      apply: (option, index) => {
        if (option.line === undefined) return;
        const { span, text } = lineEdit(lineText, option.line);
        this.modPicker.close();
        handler({ line, span, text, lineText });
        // The edit re-rendered the panel: keep switching bits on the field as it is now
        if (choices.kind === 'toggles') {
          const next = [...this.bodyEl.querySelectorAll<HTMLElement>(`.instr-info-bit--editable[data-mod="${mod}"]`)]
            .find(c => c.dataset.name === name);
          if (next) this.openModifier(next, mod, index, lane);
        }
      },
      onClose: () => cell.classList.remove('instr-info-bit--active'),
    });
  }

  update(assemblyResult: AssemblyResult | null, cursorLine: number): void {
    this.shown = null;
    this.lastResult = assemblyResult;
    this.lastCursor = cursorLine;
    // A preview of VOP3's fields lasts while the cursor stays on its line
    if (this.previewLine !== cursorLine) this.previewLine = null;
    if (!assemblyResult) {
      this.setBody(PLACEHOLDER);
      return;
    }

    const lines = this.lastSource.split('\n');
    const instr = assemblyResult.instructions.find(i => i.line === cursorLine);
    if (instr) {
      const info = lookupByMnemonic(instr.mnemonic);
      if (!info) {
        this.setBody('<div class="instr-info-placeholder">Unknown instruction</div>');
        return;
      }
      this.renderFull(instr, info, cursorLine, (lines[cursorLine - 1] ?? '').replace(/\r$/, ''));
      return;
    }

    // No assembled instruction on this line (e.g. it has an error): show what we know about the mnemonic
    if (cursorLine >= 1 && cursorLine <= lines.length) {
      const match = lines[cursorLine - 1].trim().match(/^([a-z_][a-z0-9_]*)/i);
      const info = match ? lookupByMnemonic(match[1].toLowerCase().replace(/_(e32|e64|dpp|sdwa)$/, '')) : undefined;
      if (info) {
        this.renderMetaOnly(info);
        return;
      }
    }

    this.setBody(PLACEHOLDER);
  }

  setSource(source: string): void {
    this.lastSource = source;
  }

  private renderFull(instr: ParsedInstruction, info: OpcodeInfo, line: number, lineText: string): void {
    let words: number[] = [];
    let encodeError = '';
    try {
      words = encodeInstruction(instr);
    } catch (e) {
      encodeError = (e as Error).message;
    }
    // Fields are editable while the line still holds the instruction as assembled
    const editable = !!this.editHandler && words.length > 0 && checkLine(lineText).words !== undefined;
    if (editable) this.shown = { line, lineText, instr, bytes: words.length * 4 };
    const encodings = editable ? this.encodingChoices(lineText) : null;

    // A preview shows the VOP3 encoding the line takes once one of its fields holds something the 32-bit one cannot
    const vop3 = encodings?.find(o => o.key === 'vop3');
    let shownWords = words;
    if (this.previewLine === line && vop3?.preview && vop3.line === lineText) {
      try {
        shownWords = encodeInstruction({ ...instr, forceVop3: true });
      } catch {
        shownWords = words;
      }
    }
    const previewing = shownWords !== words;
    const decoded = shownWords.length ? decodeBinary(Uint32Array.from(shownWords))[0] : undefined;
    const layout = decoded ? layoutFor({ info, instr, decoded }, shownWords) : [];

    let opcodeText = `opcode: ${hexVal(info.opcode)}`;
    if (decoded && (decoded.encoding === 'VOP3A' || decoded.encoding === 'VOP3B') && info.format !== InstructionFormat.VOP3) {
      opcodeText += ` (VOP3: ${hexVal((shownWords[0] >>> 16) & 0x3FF, 3)})`;
    }

    const format = !decoded ? info.format : previewing ? `${decoded.encoding} preview (the line is ${info.format})` : encodingName(decoded, info);
    let html = this.metaHtml(format, opcodeText, info);
    html += this.descriptionHtml(info, buildFormula(info, instr));
    if (encodeError) html += `<div class="instr-info-desc" style="color:#f85149">Cannot encode: ${escapeHtml(encodeError)}</div>`;

    let anyEditable = false;
    layout.forEach((dword, i) => {
      const word = shownWords[i] >>> 0;
      html += `<div class="instr-info-diagram">`;
      const label = `<span class="instr-info-diagram-label">${layout.length > 1 ? `DWORD ${i} · ` : ''}${escapeHtml(dword.label)}</span>`;
      // The encoding switch sits beside the label of the first dword, which it changes
      html += i === 0 && encodings
        ? `<div class="instr-info-diagram-head">${label}${encodingSwitchHtml(encodings, words.length * 4, previewing)}</div>` : label;
      html += `<div class="instr-info-bitfield"><div class="instr-info-ruler">`;
      for (const f of dword.fields) {
        const width = f.hi - f.lo + 1;
        html += `<div class="instr-info-ruler-cell" style="flex:${width}"><span>${f.hi}</span>${width > 1 ? `<span>${f.lo}</span>` : ''}</div>`;
      }
      html += `</div><div class="instr-info-fields">`;
      for (const f of dword.fields) {
        const width = f.hi - f.lo + 1;
        const value = width === 32 ? word : (word >>> f.lo) & ((1 << width) - 1);
        const text = f.show(value, shownWords);
        let canEdit = editable && !!f.slot && !!instr.spans?.[f.slot];
        let why = '';
        if (editable && f.mod) {
          // A modifier field can be clicked when one of its other values assembles (for a bit of one source, that
          // source's); otherwise the tip says why not
          const options = this.modifierChoices(lineText, f.mod, f.lane)?.options ?? [];
          const own = f.source === undefined ? options : options.slice(f.source, f.source + 1);
          canEdit = own.some(o => o.line !== undefined && o.line !== lineText);
          if (!canEdit) why = (own.find(o => o.error && o.operand !== '—') ?? own.find(o => o.error))?.error ?? '';
        }
        anyEditable ||= canEdit;
        const tip = `${f.name || 'reserved'} [${f.hi}:${f.lo}] = ${hexVal(value, 1)}${canEdit ? ' — click to change' : why ? ` — ${why}` : ''}`;
        const style = `flex:${width};--field-color:${f.color};--field-bg:${f.color}15;--field-hover:${f.color}38;border-color:${f.color}`;
        const data = f.mod
          ? `data-mod="${f.mod}"${f.source !== undefined ? ` data-source="${f.source}"` : ''}${f.lane !== undefined ? ` data-lane="${f.lane}"` : ''}`
          : `data-slot="${f.slot}"`;
        html += canEdit
          ? `<div class="instr-info-bit instr-info-bit--editable" style="${style}" ${data} ` +
            `data-name="${escapeHtml(f.name)}" data-color="${f.color}" title="${escapeHtml(tip)}" ` +
            `tabindex="0" role="button" aria-haspopup="dialog">`
          : `<div class="instr-info-bit" style="${style}" title="${escapeHtml(tip)}">`;
        if (f.name && f.name !== text) {
          html += `<span class="instr-info-field-name" style="color:${f.color}80">${escapeHtml(f.name)}</span>`;
        }
        html += `<span class="instr-info-field-value" style="color:${f.color}">${escapeHtml(text)}</span>`;
        if (canEdit) html += `<span class="instr-info-edit-mark" aria-hidden="true">▾</span>`;
        html += `</div>`;
      }
      html += `</div></div></div>`;
    });

    const summary = decoded ? modifierSummary(decoded, info) : '';
    if (summary) {
      const [kind, ...rest] = summary.split(' ');
      html += `<div class="instr-info-dpp"><span class="instr-info-field-name" style="color:#ff9800">${escapeHtml(kind)}</span> `;
      html += `<span>${escapeHtml(rest.join(' '))}</span></div>`;
    }
    if (previewing && vop3?.preview) {
      html += `<div class="instr-info-preview-note">Preview: the line stays ${escapeHtml(info.format)} until it uses something only ` +
        `${escapeHtml(vop3.label)} holds: ${escapeHtml(orList(vop3.preview))}. Set one with the fields marked ▾.</div>`;
    }

    if (words.length) {
      const hex = (ws: number[]) => ws.map(w => (w >>> 0).toString(16).padStart(8, '0')).join(' ');
      html += `<div class="instr-info-hex">Binary: <span>${hex(words)}</span>`;
      if (previewing) html += ` · as ${escapeHtml(vop3?.label ?? 'VOP3')}: <span>${hex(shownWords)}</span>`;
      if (anyEditable || encodings) {
        const hint = encodings ? 'Click a field marked ▾ or another encoding to change it' : 'Click a field marked ▾ to change it';
        html += `<em class="instr-info-edit-hint">${hint}</em>`;
      }
      html += `</div>`;
    }

    this.setBody(html);
  }

  private renderMetaOnly(info: OpcodeInfo): void {
    let html = this.metaHtml(info.format, `opcode: ${hexVal(info.opcode)}`, info);
    html += this.descriptionHtml(info, '');
    html += `<div class="instr-info-formula">${escapeHtml(info.syntax)}</div>`;
    this.setBody(html);
  }

  private metaHtml(format: string, opcodeText: string, info: OpcodeInfo): string {
    return `<div class="instr-info-meta">` +
      `<span class="instr-info-format">${escapeHtml(format)}</span>` +
      `<span class="instr-info-sep">|</span>` +
      `<span class="instr-info-opcode">${escapeHtml(opcodeText)}</span>` +
      `<span class="instr-info-sep">|</span>` +
      `<span class="instr-info-mnemonic">${escapeHtml(info.mnemonic)}</span>` +
      (info.cycles ? `<span class="instr-info-sep">|</span><span class="instr-info-cycles" ` +
        `title="${rateName(info.cycles)}: ${info.cycles} simulated cycles, where most instructions take 1">${info.cycles} cycles</span>` : '') +
      `</div>`;
  }

  /** First description line, the formula (with real operands when known), then any further notes. */
  private descriptionHtml(info: OpcodeInfo, formula: string): string {
    const [first, ...rest] = info.description.split('\n');
    const formulaLine = formulaLineOf(info);
    let html = `<div class="instr-info-desc">${escapeHtml(first)}</div>`;
    const shownFormula = formula || formulaLine?.trim();
    if (shownFormula) html += `<div class="instr-info-formula">${escapeHtml(shownFormula)}</div>`;
    for (const note of rest) {
      if (note.trim() && note !== formulaLine) html += `<div class="instr-info-desc">${escapeHtml(note.trim())}</div>`;
    }
    return html;
  }
}
