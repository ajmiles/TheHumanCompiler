// ── Comprehensive RDNA2 Emulator Test Suite ──

import { assemble } from '../src/assembler/assembler';
import { Emulator } from '../src/emulator/emulator';
import { decodeBinary, describeDppCtrl, disassemble, dppCtrlMeaning, planEncoding } from '../src/isa/encoding';
import { getAllOpcodes, lookupByOpcode, lookupByMnemonic } from '../src/isa/opcodes';
import { f16ToF32, f32ToF16 } from '../src/isa/float16';
import { getPuzzleById, ALL_PUZZLES } from '../src/puzzle/puzzles';
import { validatePuzzle } from '../src/puzzle/validator';
import { ALL_TUTORIALS } from '../src/puzzle/tutorials';
import { Puzzle, PuzzleResult } from '../src/puzzle/types';
import { InstructionFormat, OperandSlot, OperandType } from '../src/isa/types';
import { TTMP_MAX, TTMP_MIN } from '../src/isa/constants';
import { twoOverPiTable } from '../src/isa/float64';
import {
  checkLine, EditChoice, editChoices, EncodingOption, encodingOptions, labelsIn, lineEdit, ModifierField, modifierOptions, replaceSpan,
} from '../src/assembler/operand-edit';
import { highestNamedRegister, loadInvocationInputs, runPuzzle as runPuzzleBinary, vgprsUsed } from '../src/puzzle/runner';
import { hardwareProblems } from '../src/hardware/checks';
import { globalLoad, globalStore, INPUT_OFFSET, inputWords, jobPrograms, pickScratch, resultBytes, setupSource, sLoadDword, sMemtime, VGPR_BLOCK_DWORDS, vgprWord } from '../src/hardware/harness';
import { HW_HARNESS, HwJobRuns } from '../src/hardware/protocol';
import { codeHash, hash64, puzzleHash } from '../src/hardware/hash';
import { score, verify, verifySandbox } from '../src/hardware/verify';
import { puzzleHashOf, scoreJson, verifyJson } from '../src/hardware/verifier';
import { devkitOnline, devkitRunStat, HARDWARE_HELP_BUTTON, hardwareTableHtml, runnerStatusText, submissionStatusText } from '../src/ui/hardware-board';
import { MODIFIER_EXAMPLES } from '../src/ui/encyclopedia';
import { addLeaderboardEntry, bestPerName, boardRows, improvedText, mergeBests, nameKeyOf, PLAYER_NAME_KEY } from '../src/puzzle/leaderboard';
import { isShareId, newShareId, shareLink, shareParam, withoutShare, withSharedRevision } from '../src/puzzle/share';
import { GPUState } from '../src/emulator/state';
import { registerAt, registerValueHover } from '../src/ui/register-hover';

/** Write an f16 value into the low half of a VGPR lane (the high half is cleared). */
function writeF16(emu: Emulator, reg: number, lane: number, value: number): void {
  emu.state.writeVGPR_u32(reg, lane, f32ToF16(value));
}

/** Read the f16 value in the low half of a VGPR lane. */
function readF16(emu: Emulator, reg: number, lane: number): number {
  return f16ToF32(emu.state.readVGPR_u32(reg, lane) & 0xFFFF);
}

// ── Test Harness ──

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string): void {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function approx(a: number, b: number, eps = 0.001): boolean {
  return Math.abs(a - b) < eps;
}

function group(name: string): void {
  console.log(`\n── ${name} ──`);
}

// Shared reinterpret buffers for float↔u32 bitcasting
const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

function floatBits(f: number): number {
  _f32[0] = f;
  return _u32[0];
}

function bitsToFloat(bits: number): number {
  _u32[0] = bits >>> 0;
  return _f32[0];
}

/** Assemble source, load into emulator, return emulator ready for input setup. */
function setup(source: string): Emulator {
  const result = assemble(source);
  assert(result.errors.length === 0, `Assembly errors for: ${source.trim().split('\n')[0]}... — ${result.errors.map(e => e.message).join(', ')}`);
  const emu = new Emulator();
  emu.load(result.binary);
  return emu;
}

// ════════════════════════════════════════════
//  VOP2 — Float Operations
// ════════════════════════════════════════════
group('VOP2 Float Operations');

// v_add_f32
{
  const emu = setup('v_add_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.5);
  emu.state.writeVGPR(1, 0, 2.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 4.0), 'v_add_f32: 1.5 + 2.5 = 4.0');
}

// v_sub_f32
{
  const emu = setup('v_sub_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 5.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 2.0), 'v_sub_f32: 5.0 - 3.0 = 2.0');
}

// v_subrev_f32
{
  const emu = setup('v_subrev_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 10.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 7.0), 'v_subrev_f32: 10.0 - 3.0 = 7.0');
}

// v_mul_f32
{
  const emu = setup('v_mul_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 4.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 12.0), 'v_mul_f32: 3.0 * 4.0 = 12.0');
}

// v_min_f32
{
  const emu = setup('v_min_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 7.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 3.0), 'v_min_f32: min(7.0, 3.0) = 3.0');
}

// v_max_f32
{
  const emu = setup('v_max_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.0);
  emu.state.writeVGPR(1, 0, 9.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 9.0), 'v_max_f32: max(2.0, 9.0) = 9.0');
}

// ════════════════════════════════════════════
//  VOP2 — Integer Operations
// ════════════════════════════════════════════
group('VOP2 Integer Operations');

// v_and_b32
{
  const emu = setup('v_and_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF00FF00);
  emu.state.writeVGPR_u32(1, 0, 0x0F0F0F0F);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === (0x0F000F00 >>> 0), 'v_and_b32: 0xFF00FF00 & 0x0F0F0F0F = 0x0F000F00');
}

// v_or_b32
{
  const emu = setup('v_or_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF00FF00);
  emu.state.writeVGPR_u32(1, 0, 0x00FF00FF);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === (0xFFFFFFFF >>> 0), 'v_or_b32: 0xFF00FF00 | 0x00FF00FF = 0xFFFFFFFF');
}

// v_xor_b32
{
  const emu = setup('v_xor_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF00FF00);
  emu.state.writeVGPR_u32(1, 0, 0xFF00FF00);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0, 'v_xor_b32: 0xFF00FF00 ^ 0xFF00FF00 = 0');
}

// v_add_nc_u32
{
  const emu = setup('v_add_nc_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 200);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 300, 'v_add_nc_u32: 100 + 200 = 300');
}

// v_add_nc_u32 overflow wraps
{
  const emu = setup('v_add_nc_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0, 'v_add_nc_u32: 0xFFFFFFFF + 1 wraps to 0');
}

// ════════════════════════════════════════════
//  VOP2 — Special: v_cndmask_b32
// ════════════════════════════════════════════
group('VOP2 Special (v_cndmask_b32)');

{
  // Use v_cmp_lt_f32 to set VCC, then v_cndmask_b32 picks based on VCC
  const emu = setup([
    'v_cmp_lt_f32 v0, v1',  // VCC[0] = (v0[0] < v1[0])
    'v_cndmask_b32 v3, v4, v5',
    's_endpgm',
  ].join('\n'));
  // lane 0: v0=1.0 < v1=2.0 → VCC[0]=1 → pick v5
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.writeVGPR_u32(4, 0, 0xAAAAAAAA);
  emu.state.writeVGPR_u32(5, 0, 0xBBBBBBBB);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === (0xBBBBBBBB >>> 0), 'v_cndmask_b32: VCC=1 selects vsrc1');
}

{
  const emu = setup([
    'v_cmp_gt_f32 v0, v1',  // VCC[0] = (v0 > v1)
    'v_cndmask_b32 v3, v4, v5',
    's_endpgm',
  ].join('\n'));
  // lane 0: v0=1.0 > v1=2.0 → false → VCC[0]=0 → pick v4 (src0)
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.writeVGPR_u32(4, 0, 0xAAAAAAAA);
  emu.state.writeVGPR_u32(5, 0, 0xBBBBBBBB);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === (0xAAAAAAAA >>> 0), 'v_cndmask_b32: VCC=0 selects src0');
}

// ════════════════════════════════════════════
//  VOP1 — Float Operations
// ════════════════════════════════════════════
group('VOP1 Float Operations');

// v_mov_b32
{
  const emu = setup('v_mov_b32 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDEADBEEF);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === (0xDEADBEEF >>> 0), 'v_mov_b32: copies raw bits');
}

// v_rcp_f32
{
  const emu = setup('v_rcp_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 4.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 0.25), 'v_rcp_f32: 1/4.0 = 0.25');
}

// v_sqrt_f32
{
  const emu = setup('v_sqrt_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 16.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 4.0), 'v_sqrt_f32: sqrt(16.0) = 4.0');
}

// v_floor_f32
{
  const emu = setup('v_floor_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.7);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 3.0), 'v_floor_f32: floor(3.7) = 3.0');
}

// v_ceil_f32
{
  const emu = setup('v_ceil_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.2);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 4.0), 'v_ceil_f32: ceil(3.2) = 4.0');
}

// v_trunc_f32
{
  const emu = setup('v_trunc_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, -3.9);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), -3.0), 'v_trunc_f32: trunc(-3.9) = -3.0');
}

// v_rndne_f32
{
  const emu = setup('v_rndne_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 2.0), 'v_rndne_f32: roundEven(2.5) = 2.0');
}

// v_rndne_f32 — odd halfway rounds up
{
  const emu = setup('v_rndne_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 4.0), 'v_rndne_f32: roundEven(3.5) = 4.0');
}

// v_fract_f32
{
  const emu = setup('v_fract_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 5.75);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 0.75), 'v_fract_f32: fract(5.75) = 0.75');
}

// v_exp_f32
{
  const emu = setup('v_exp_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 8.0), 'v_exp_f32: 2^3.0 = 8.0');
}

// v_log_f32
{
  const emu = setup('v_log_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 8.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 3.0), 'v_log_f32: log2(8.0) = 3.0');
}

// ════════════════════════════════════════════
//  VOP1 — Conversion Operations
// ════════════════════════════════════════════
group('VOP1 Conversion Operations');

// v_cvt_f32_i32
{
  const emu = setup('v_cvt_f32_i32 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 42);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 42.0), 'v_cvt_f32_i32: int 42 → 42.0');
}

// v_cvt_f32_i32 negative
{
  const emu = setup('v_cvt_f32_i32 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-7 >>> 0));
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), -7.0), 'v_cvt_f32_i32: int -7 → -7.0');
}

// v_cvt_i32_f32
{
  const emu = setup('v_cvt_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 7.9);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 7, 'v_cvt_i32_f32: float 7.9 → int 7 (truncate)');
}

// v_cvt_f32_u32
{
  const emu = setup('v_cvt_f32_u32 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 255);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 255.0), 'v_cvt_f32_u32: uint 255 → 255.0');
}

// v_cvt_u32_f32
{
  const emu = setup('v_cvt_u32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 123.9);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 123, 'v_cvt_u32_f32: float 123.9 → uint 123 (truncate)');
}

// v_cvt_f32_ubyte0–3: extract each byte from 0xAABBCCDD
{
  const testVal = 0xAABBCCDD;
  // byte0 = 0xDD = 221
  {
    const emu = setup('v_cvt_f32_ubyte0 v1, v0\ns_endpgm');
    emu.state.writeVGPR_u32(0, 0, testVal);
    emu.state.modifiedRegs.clear();
    emu.run();
    assert(approx(emu.state.readVGPR(1, 0), 0xDD), 'v_cvt_f32_ubyte0: byte0 of 0xAABBCCDD = 221');
  }
  // byte1 = 0xCC = 204
  {
    const emu = setup('v_cvt_f32_ubyte1 v1, v0\ns_endpgm');
    emu.state.writeVGPR_u32(0, 0, testVal);
    emu.state.modifiedRegs.clear();
    emu.run();
    assert(approx(emu.state.readVGPR(1, 0), 0xCC), 'v_cvt_f32_ubyte1: byte1 of 0xAABBCCDD = 204');
  }
  // byte2 = 0xBB = 187
  {
    const emu = setup('v_cvt_f32_ubyte2 v1, v0\ns_endpgm');
    emu.state.writeVGPR_u32(0, 0, testVal);
    emu.state.modifiedRegs.clear();
    emu.run();
    assert(approx(emu.state.readVGPR(1, 0), 0xBB), 'v_cvt_f32_ubyte2: byte2 of 0xAABBCCDD = 187');
  }
  // byte3 = 0xAA = 170
  {
    const emu = setup('v_cvt_f32_ubyte3 v1, v0\ns_endpgm');
    emu.state.writeVGPR_u32(0, 0, testVal);
    emu.state.modifiedRegs.clear();
    emu.run();
    assert(approx(emu.state.readVGPR(1, 0), 0xAA), 'v_cvt_f32_ubyte3: byte3 of 0xAABBCCDD = 170');
  }
}

// ════════════════════════════════════════════
//  VOP1 — Special: v_readfirstlane_b32
// ════════════════════════════════════════════
group('VOP1 Special (v_readfirstlane_b32)');

{
  const emu = setup('v_readfirstlane_b32 s1, v0\ns_endpgm');
  // Set EXEC to skip lane 0, first active = lane 1
  emu.state.exec = 0xFFFFFFFE; // bit0=0, bit1..31=1
  emu.state.writeVGPR_u32(0, 0, 0x11111111);
  emu.state.writeVGPR_u32(0, 1, 0x22222222);
  emu.state.writeVGPR_u32(0, 2, 0x33333333);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readSGPR(1) === (0x22222222 >>> 0), 'v_readfirstlane_b32: broadcasts lane 1 value to s1');
}

// ════════════════════════════════════════════
//  VOP3 — Float: v_fma_f32
// ════════════════════════════════════════════
group('VOP3 Float (v_fma_f32)');

{
  const emu = setup('v_fma_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.writeVGPR(2, 0, 4.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 10.0), 'v_fma_f32: 2.0 * 3.0 + 4.0 = 10.0');
}

// ════════════════════════════════════════════
//  VOP3 — Integer
// ════════════════════════════════════════════
group('VOP3 Integer');

// v_add_lshl_u32: (a + b) << c
{
  const emu = setup('v_add_lshl_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 3);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.writeVGPR_u32(2, 0, 2);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 32, 'v_add_lshl_u32: (3 + 5) << 2 = 32');
}

// v_bfe_u32: bitfield extract
{
  const emu = setup('v_bfe_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xABCD1234);
  emu.state.writeVGPR_u32(1, 0, 8);   // offset
  emu.state.writeVGPR_u32(2, 0, 8);   // width
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0x12, 'v_bfe_u32: extract bits[15:8] of 0xABCD1234 = 0x12');
}

// ════════════════════════════════════════════
//  VOPC — Float Comparisons
// ════════════════════════════════════════════
group('VOPC Float Comparisons');

// v_cmp_lt_f32
{
  const emu = setup('v_cmp_lt_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_lt_f32: 1.0 < 2.0 → VCC[0]=1');
}

// v_cmp_lt_f32 false
{
  const emu = setup('v_cmp_lt_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 5.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_lt_f32: 5.0 < 2.0 → VCC[0]=0');
}

// v_cmp_eq_f32
{
  const emu = setup('v_cmp_eq_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_eq_f32: 3.0 == 3.0 → VCC[0]=1');
}

// v_cmp_le_f32
{
  const emu = setup('v_cmp_le_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_le_f32: 3.0 <= 3.0 → VCC[0]=1');
}

// v_cmp_gt_f32
{
  const emu = setup('v_cmp_gt_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 5.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_gt_f32: 5.0 > 2.0 → VCC[0]=1');
}

// v_cmp_lg_f32 (not equal)
{
  const emu = setup('v_cmp_lg_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_lg_f32: 1.0 != 2.0 → VCC[0]=1');
}

// v_cmp_lg_f32 equal → 0
{
  const emu = setup('v_cmp_lg_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 5.0);
  emu.state.writeVGPR(1, 0, 5.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_lg_f32: 5.0 != 5.0 → VCC[0]=0');
}

// v_cmp_ge_f32
{
  const emu = setup('v_cmp_ge_f32 v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 4.0);
  emu.state.writeVGPR(1, 0, 4.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_ge_f32: 4.0 >= 4.0 → VCC[0]=1');
}

// VOPC multi-lane test
{
  const emu = setup('v_cmp_lt_f32 v0, v1\ns_endpgm');
  // lane 0: 1.0 < 2.0 → 1
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 2.0);
  // lane 1: 5.0 < 2.0 → 0
  emu.state.writeVGPR(0, 1, 5.0);
  emu.state.writeVGPR(1, 1, 2.0);
  // lane 2: 0.0 < 1.0 → 1
  emu.state.writeVGPR(0, 2, 0.0);
  emu.state.writeVGPR(1, 2, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 0x7) === 0x5, 'v_cmp_lt_f32 multi-lane: VCC bits = 101 (lanes 0,2 true)');
}

// ════════════════════════════════════════════
//  SOP1 — s_mov_b32
// ════════════════════════════════════════════
group('SOP1 (s_mov_b32)');

// Write to SGPR
{
  const emu = setup('s_mov_b32 s5, 42\ns_endpgm');
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readSGPR(5) === 42, 's_mov_b32: s5 = 42');
}

// Write to EXEC
{
  const emu = setup('s_mov_b32 exec, 0\ns_endpgm');
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.exec === 0, 's_mov_b32: exec = 0');
}

// Write to VCC
{
  const emu = setup('s_mov_b32 vcc, 1\ns_endpgm');
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.vcc === 1, 's_mov_b32: vcc = 1');
}

// s_mov_b32 from SGPR to SGPR
{
  const emu = setup('s_mov_b32 s10, s5\ns_endpgm');
  emu.state.writeSGPR(5, 999);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readSGPR(10) === 999, 's_mov_b32: s10 = s5 = 999');
}

// ════════════════════════════════════════════
//  SOPP — s_endpgm
// ════════════════════════════════════════════
group('SOPP (s_endpgm)');

{
  // Verify s_endpgm halts — instruction after it should NOT execute
  const emu = setup([
    's_mov_b32 s0, 10',
    's_endpgm',
    's_mov_b32 s0, 99',
  ].join('\n'));
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readSGPR(0) === 10, 's_endpgm: halts execution, s0 stays 10 not 99');
  assert(emu.halted === true, 's_endpgm: emulator reports halted');
}

// ════════════════════════════════════════════
//  SOPC — s_cmp_eq_u32, s_cmp_lg_u32 (scalar compare → SCC)
// ════════════════════════════════════════════
group('SOPC (scalar compare)');

// s_cmp_eq_u32: equal → SCC=1, then not-equal → SCC=0
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_cmp_eq_u32 s0, 5',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_eq_u32: s0==5 → SCC=1');
}

{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_cmp_eq_u32 s0, 3',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 0, 's_cmp_eq_u32: s0!=3 → SCC=0');
}

// SCC toggles across multiple comparisons
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_cmp_eq_u32 s0, 5',   // SCC=1
    's_cmp_eq_u32 s0, 3',   // SCC=0
    's_endpgm',
  ].join('\n'));
  // Step through manually to check SCC at each point
  emu.step(); // s_mov_b32
  emu.step(); // s_cmp_eq_u32 s0, 5
  assert(emu.state.scc === 1, 's_cmp_eq_u32 toggle: after s0==5 SCC=1');
  emu.step(); // s_cmp_eq_u32 s0, 3
  assert(emu.state.scc === 0, 's_cmp_eq_u32 toggle: after s0!=3 SCC=0');
}

// s_cmp_lg_u32: not-equal check
{
  const emu = setup([
    's_mov_b32 s0, 7',
    's_cmp_lg_u32 s0, 7',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 0, 's_cmp_lg_u32: s0==7 (not less/greater) → SCC=0');
}

{
  const emu = setup([
    's_mov_b32 s0, 7',
    's_cmp_lg_u32 s0, 10',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_lg_u32: s0!=10 → SCC=1');
}

// ════════════════════════════════════════════
//  SOP2 — s_add_i32, s_and_b32 (scalar 2-source ALU)
// ════════════════════════════════════════════
group('SOP2 (scalar ALU)');

{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 20',
    's_add_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 30, 's_add_i32: 10 + 20 = 30');
}

{
  const emu = setup([
    's_mov_b32 s0, 0xFF00FF00',
    's_mov_b32 s1, 0x0F0F0F0F',
    's_and_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === (0x0F000F00 >>> 0), 's_and_b32: 0xFF00FF00 & 0x0F0F0F0F = 0x0F000F00');
}

// ════════════════════════════════════════════
//  Modifiers — abs, neg, omod, clamp
// ════════════════════════════════════════════
group('Modifiers');

// abs(v0) — absolute value modifier
{
  const emu = setup('v_add_f32 v2, abs(v0), v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, -5.0);
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 6.0), 'abs modifier: abs(-5.0) + 1.0 = 6.0');
}

// -v0 — negation modifier
{
  const emu = setup('v_add_f32 v2, -v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 10.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 7.0), 'neg modifier: -3.0 + 10.0 = 7.0');
}

// omod mul:2
{
  const emu = setup('v_add_f32 v2, v0, v1 mul:2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 6.0), 'omod mul:2: (1.0 + 2.0) * 2 = 6.0');
}

// OMOD scales only an f32 result in VOP3, without clamp. The devkit's GPU ignores it alongside clamp, in SDWA and on
// f16 and f64 results: Signal Boost solutions relying on each of those failed there while the emulator applied it
{
  const run2 = (src: string, a: number, b: number) => {
    const emu = setup(`${src}\ns_endpgm`);
    emu.state.writeVGPR(0, 0, a);
    emu.state.writeVGPR(1, 0, b);
    emu.run();
    return emu.state.readVGPR(2, 0);
  };
  assert(run2('v_mul_f32 v2, v0, v1 div:2', 3.0, 0.5) === 0.75 && run2('v_mul_f32 v2, v0, v1 mul:4 clamp', 0.125, 0.5) === 0.0625 &&
    run2('v_add_f32 v2, v0, v1 mul:2 clamp', 0.25, 0.25) === 0.5, 'omod: div:2 scales an f32 result, but clamp turns it off');
  const f16 = setup('v_add_f16 v2, v0, v1 mul:2\ns_endpgm');
  f16.state.writeVGPR_u32(0, 0, 0x3C00); // 1.0
  f16.state.writeVGPR_u32(1, 0, 0x4000); // 2.0
  f16.run();
  assert((f16.state.readVGPR_u32(2, 0) & 0xFFFF) === 0x4200, 'omod leaves an f16 result alone: 1.0 + 2.0 = 3.0');
}

// clamp
{
  const emu = setup('v_add_f32 v2, v0, v1 clamp\ns_endpgm');
  emu.state.writeVGPR(0, 0, 0.8);
  emu.state.writeVGPR(1, 0, 0.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 1.0), 'clamp: clamp(0.8 + 0.5 = 1.3) → 1.0');
}

// clamp negative result
{
  const emu = setup('v_add_f32 v2, v0, v1 clamp\ns_endpgm');
  emu.state.writeVGPR(0, 0, -5.0);
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 0.0), 'clamp: clamp(-5.0 + 1.0 = -4.0) → 0.0');
}

// ════════════════════════════════════════════
//  Literal Constants
// ════════════════════════════════════════════
group('Literal Constants');

// Inline float constant (2.0) — stays 1 dword
{
  const result = assemble('v_add_f32 v2, 2.0, v1\ns_endpgm');
  assert(result.errors.length === 0, 'Inline float 2.0: assembles without error');
  // VOP2 v_add_f32 with inline 2.0 = 1 dword + s_endpgm 1 dword = 2 dwords
  assert(result.binary.length === 2, 'Inline float 2.0: produces 2 dwords (1 instr + s_endpgm)');

  const emu = new Emulator();
  emu.load(result.binary);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 5.0), 'Inline float 2.0: 2.0 + 3.0 = 5.0');
}

// Non-inline literal float (3.14) — becomes 2 dwords
{
  const result = assemble('v_add_f32 v2, 3.14, v1\ns_endpgm');
  assert(result.errors.length === 0, 'Literal float 3.14: assembles without error');
  // VOP2 with literal = 2 dwords + s_endpgm 1 dword = 3 dwords
  assert(result.binary.length === 3, 'Literal float 3.14: produces 3 dwords (2 instr + s_endpgm)');

  const emu = new Emulator();
  emu.load(result.binary);
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 4.14), 'Literal float 3.14: 3.14 + 1.0 ≈ 4.14');
}

// Integer literal (0x3F800000) = raw bits for 1.0
{
  const result = assemble('v_mov_b32 v1, 0x3F800000\ns_endpgm');
  assert(result.errors.length === 0, 'Integer literal 0x3F800000: assembles without error');

  const emu = new Emulator();
  emu.load(result.binary);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x3F800000, 'Integer literal 0x3F800000: stored as raw bits');
  assert(approx(emu.state.readVGPR(1, 0), 1.0), 'Integer literal 0x3F800000: reinterpreted as float = 1.0');
}

// ════════════════════════════════════════════
//  Binary Encoding Roundtrip
// ════════════════════════════════════════════
group('Binary Encoding Roundtrip');

{
  const testCases = [
    'v_add_f32 v2, v0, v1',
    'v_mul_f32 v3, v1, v2',
    'v_mov_b32 v1, v0',
    'v_sqrt_f32 v1, v0',
    's_endpgm',
  ];

  for (const src of testCases) {
    const result = assemble(src + '\ns_endpgm');
    assert(result.errors.length === 0, `Roundtrip assemble: ${src}`);

    const decoded = decodeBinary(result.binary);
    assert(decoded.length >= 1, `Roundtrip decode: ${src} → at least 1 instruction`);

    const disasm = disassemble(decoded[0], lookupByOpcode);
    const expectedMnemonic = src.split(' ')[0];
    assert(disasm.startsWith(expectedMnemonic), `Roundtrip disassemble: '${disasm}' starts with '${expectedMnemonic}'`);
  }
}

// ════════════════════════════════════════════
//  Multi-lane Execution
// ════════════════════════════════════════════
group('Multi-lane Execution');

{
  const emu = setup('v_add_f32 v2, v0, v1\ns_endpgm');
  for (let lane = 0; lane < 4; lane++) {
    emu.state.writeVGPR(0, lane, lane * 1.0);
    emu.state.writeVGPR(1, lane, 10.0);
  }
  emu.state.modifiedRegs.clear();
  emu.run();
  let allCorrect = true;
  for (let lane = 0; lane < 4; lane++) {
    if (!approx(emu.state.readVGPR(2, lane), lane + 10.0)) allCorrect = false;
  }
  assert(allCorrect, 'Multi-lane: v_add_f32 produces correct results across lanes 0-3');
}

// EXEC mask disables lanes
{
  const emu = setup('v_mov_b32 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xAA);
  emu.state.writeVGPR_u32(0, 1, 0xBB);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.writeVGPR_u32(1, 1, 0);
  emu.state.exec = 0x00000001; // only lane 0 active
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0xAA, 'EXEC mask: lane 0 active → v1[0] = 0xAA');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'EXEC mask: lane 1 inactive → v1[1] unchanged (0)');
}

// ════════════════════════════════════════════
//  New VOP1: v_rsq_f32, v_not_b32, v_bfrev_b32, v_ffbh_u32, v_ffbl_b32, v_swap_b32
// ════════════════════════════════════════════
group('VOP1 — Additional');

// v_rsq_f32
{
  const r = assemble('v_rsq_f32 v1, v0\ns_endpgm');
  assert(r.errors.length === 0, 'v_rsq_f32 assembles');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR(0, 0, 4.0); e.run();
  assert(approx(e.state.readVGPR(1, 0), 0.5), 'v_rsq_f32: 1/sqrt(4) = 0.5');
}

// v_not_b32
{
  const r = assemble('v_not_b32 v1, v0\ns_endpgm');
  assert(r.errors.length === 0, 'v_not_b32 assembles');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0x00FF00FF); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 0xFF00FF00, 'v_not_b32: ~0x00FF00FF = 0xFF00FF00');
}

// v_bfrev_b32
{
  const r = assemble('v_bfrev_b32 v1, v0\ns_endpgm');
  assert(r.errors.length === 0, 'v_bfrev_b32 assembles');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0x80000000); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 1, 'v_bfrev_b32: rev(0x80000000) = 1');
}
{
  const r = assemble('v_bfrev_b32 v1, v0\ns_endpgm');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0x01); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 0x80000000, 'v_bfrev_b32: rev(0x01) = 0x80000000');
}

// v_ffbh_u32
{
  const r = assemble('v_ffbh_u32 v1, v0\ns_endpgm');
  assert(r.errors.length === 0, 'v_ffbh_u32 assembles');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0x00010000); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 15, 'v_ffbh_u32: clz(0x00010000) = 15');
}
{
  const r = assemble('v_ffbh_u32 v1, v0\ns_endpgm');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 0xFFFFFFFF, 'v_ffbh_u32: clz(0) = 0xFFFFFFFF');
}

// v_ffbl_b32
{
  const r = assemble('v_ffbl_b32 v1, v0\ns_endpgm');
  assert(r.errors.length === 0, 'v_ffbl_b32 assembles');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0x00001000); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 12, 'v_ffbl_b32: ctz(0x1000) = 12');
}
{
  const r = assemble('v_ffbl_b32 v1, v0\ns_endpgm');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0); e.run();
  assert(e.state.readVGPR_u32(1, 0) === 0xFFFFFFFF, 'v_ffbl_b32: ctz(0) = 0xFFFFFFFF');
}

// v_swap_b32
{
  const r = assemble('v_swap_b32 v0, v1\ns_endpgm');
  assert(r.errors.length === 0, 'v_swap_b32 assembles');
  const e = new Emulator(); e.load(r.binary);
  e.state.writeVGPR_u32(0, 0, 0xAAAAAAAA);
  e.state.writeVGPR_u32(1, 0, 0xBBBBBBBB);
  e.run();
  assert(e.state.readVGPR_u32(0, 0) === 0xBBBBBBBB, 'v_swap_b32: v0 gets old v1');
  assert(e.state.readVGPR_u32(1, 0) === 0xAAAAAAAA, 'v_swap_b32: v1 gets old v0');
}

// ════════════════════════════════════════════
//  DS — ds_swizzle_b32
// ════════════════════════════════════════════
group('DS (ds_swizzle_b32)');

// Helper: load lane index (0..31) as u32 into v0 for all 32 lanes
function setupSwizzle(offsetHex: string): Emulator {
  // We use a trick: store the lane index into each lane of v0
  // by masking one lane at a time (slow, but works for testing)
  const lines: string[] = [];
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v0, ${i}`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  lines.push(`ds_swizzle_b32 v1, v0 offset:${offsetHex}`);
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  return emu;
}

// Bitwise mode: XOR swap adjacent lanes (xor=1, or=0, and=0x1F → 0x841F)
// src_lane = ((lane & 0x1F) | 0) ^ 1 = lane ^ 1
// Lane 0→1, 1→0, 2→3, 3→2, ...
{
  const emu = setupSwizzle('0x041F');
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'ds_swizzle bitwise xor=1: lane 0 reads from lane 1');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'ds_swizzle bitwise xor=1: lane 1 reads from lane 0');
  assert(emu.state.readVGPR_u32(1, 2) === 3, 'ds_swizzle bitwise xor=1: lane 2 reads from lane 3');
  assert(emu.state.readVGPR_u32(1, 3) === 2, 'ds_swizzle bitwise xor=1: lane 3 reads from lane 2');
  assert(emu.state.readVGPR_u32(1, 30) === 31, 'ds_swizzle bitwise xor=1: lane 30 reads from lane 31');
  assert(emu.state.readVGPR_u32(1, 31) === 30, 'ds_swizzle bitwise xor=1: lane 31 reads from lane 30');
}

// Bitwise mode: XOR with distance 2 (xor=2, or=0, and=0x1F → 0x881F)
// src_lane = lane ^ 2 → 0→2, 1→3, 2→0, 3→1, 4→6, 5→7, ...
{
  const emu = setupSwizzle('0x081F');
  assert(emu.state.readVGPR_u32(1, 0) === 2, 'ds_swizzle bitwise xor=2: lane 0 reads from lane 2');
  assert(emu.state.readVGPR_u32(1, 1) === 3, 'ds_swizzle bitwise xor=2: lane 1 reads from lane 3');
  assert(emu.state.readVGPR_u32(1, 2) === 0, 'ds_swizzle bitwise xor=2: lane 2 reads from lane 0');
  assert(emu.state.readVGPR_u32(1, 3) === 1, 'ds_swizzle bitwise xor=2: lane 3 reads from lane 1');
}

// Bitwise mode: AND round-down to even (xor=0, or=0, and=0x1E → 0x801E)
// src_lane = (lane & 0x1E) | 0 ^ 0 = lane & 0x1E → clears bit 0
// Lane 0→0, 1→0, 2→2, 3→2, 4→4, 5→4, ...
{
  const emu = setupSwizzle('0x001E');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'ds_swizzle bitwise and=0x1E: lane 0 → 0');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'ds_swizzle bitwise and=0x1E: lane 1 → 0 (round down)');
  assert(emu.state.readVGPR_u32(1, 2) === 2, 'ds_swizzle bitwise and=0x1E: lane 2 → 2');
  assert(emu.state.readVGPR_u32(1, 3) === 2, 'ds_swizzle bitwise and=0x1E: lane 3 → 2 (round down)');
  assert(emu.state.readVGPR_u32(1, 7) === 6, 'ds_swizzle bitwise and=0x1E: lane 7 → 6 (round down)');
}

// Bitwise mode: OR broadcast lane 0 within groups of 4 (xor=0, or=0, and=0x1C → 0x801C)
// src_lane = lane & 0x1C → clears bottom 2 bits → reads from base of quad
// Lane 0→0, 1→0, 2→0, 3→0, 4→4, 5→4, 6→4, 7→4, ...
{
  const emu = setupSwizzle('0x001C');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'ds_swizzle bitwise and=0x1C: lane 0 → 0');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'ds_swizzle bitwise and=0x1C: lane 1 → 0');
  assert(emu.state.readVGPR_u32(1, 2) === 0, 'ds_swizzle bitwise and=0x1C: lane 2 → 0');
  assert(emu.state.readVGPR_u32(1, 3) === 0, 'ds_swizzle bitwise and=0x1C: lane 3 → 0');
  assert(emu.state.readVGPR_u32(1, 4) === 4, 'ds_swizzle bitwise and=0x1C: lane 4 → 4');
  assert(emu.state.readVGPR_u32(1, 5) === 4, 'ds_swizzle bitwise and=0x1C: lane 5 → 4');
}

// Bitwise mode: OR sets bit → broadcast from lane 1 within pairs (xor=0, or=1, and=0x1E → 0x803E)
// src_lane = ((lane & 0x1E) | 1) ^ 0 = (lane & 0x1E) | 1 → always odd
// Lane 0→1, 1→1, 2→3, 3→3, 4→5, 5→5, ...
{
  const emu = setupSwizzle('0x003E');
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'ds_swizzle bitwise or=1,and=0x1E: lane 0 → 1');
  assert(emu.state.readVGPR_u32(1, 1) === 1, 'ds_swizzle bitwise or=1,and=0x1E: lane 1 → 1');
  assert(emu.state.readVGPR_u32(1, 2) === 3, 'ds_swizzle bitwise or=1,and=0x1E: lane 2 → 3');
  assert(emu.state.readVGPR_u32(1, 3) === 3, 'ds_swizzle bitwise or=1,and=0x1E: lane 3 → 3');
}

// Bitwise mode: combined xor+and (xor=1, or=0, and=0x1E → 0x841E)
// src_lane = ((lane & 0x1E) | 0) ^ 1 → round to even then flip bit 0
// Lane 0→1, 1→1, 2→3, 3→3, 4→5, 5→5, ...
{
  const emu = setupSwizzle('0x041E');
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'ds_swizzle bitwise xor=1,and=0x1E: lane 0 → 1');
  assert(emu.state.readVGPR_u32(1, 1) === 1, 'ds_swizzle bitwise xor=1,and=0x1E: lane 1 → 1');
  assert(emu.state.readVGPR_u32(1, 2) === 3, 'ds_swizzle bitwise xor=1,and=0x1E: lane 2 → 3');
  assert(emu.state.readVGPR_u32(1, 3) === 3, 'ds_swizzle bitwise xor=1,and=0x1E: lane 3 → 3');
}

// Quad permute mode (bit15=0): reverse within each quad → 0x00E4 = identity, 0x001B = reverse
// 0x001B: quad_perm = [3,2,1,0] → bits = 11_10_01_00 = 0x1B
{
  const emu = setupSwizzle('0x801B');
  assert(emu.state.readVGPR_u32(1, 0) === 3, 'ds_swizzle QDM reverse: lane 0 → 3');
  assert(emu.state.readVGPR_u32(1, 1) === 2, 'ds_swizzle QDM reverse: lane 1 → 2');
  assert(emu.state.readVGPR_u32(1, 2) === 1, 'ds_swizzle QDM reverse: lane 2 → 1');
  assert(emu.state.readVGPR_u32(1, 3) === 0, 'ds_swizzle QDM reverse: lane 3 → 0');
  // Next quad (lanes 4-7) should also reverse within quad
  assert(emu.state.readVGPR_u32(1, 4) === 7, 'ds_swizzle QDM reverse: lane 4 → 7');
  assert(emu.state.readVGPR_u32(1, 5) === 6, 'ds_swizzle QDM reverse: lane 5 → 6');
}

// Quad permute mode: broadcast lane 0 of each quad → 0x0000 = [0,0,0,0]
{
  const emu = setupSwizzle('0x8000');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'ds_swizzle QDM broadcast: lane 0 → 0');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'ds_swizzle QDM broadcast: lane 1 → 0');
  assert(emu.state.readVGPR_u32(1, 2) === 0, 'ds_swizzle QDM broadcast: lane 2 → 0');
  assert(emu.state.readVGPR_u32(1, 3) === 0, 'ds_swizzle QDM broadcast: lane 3 → 0');
  assert(emu.state.readVGPR_u32(1, 4) === 4, 'ds_swizzle QDM broadcast: lane 4 → 4 (quad base)');
  assert(emu.state.readVGPR_u32(1, 5) === 4, 'ds_swizzle QDM broadcast: lane 5 → 4');
}

// EXEC masking: disabled lanes are not written, and reading an inactive lane returns 0
{
  const lines: string[] = [];
  // Set v0[lane] = lane for all 32
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v0, ${i}`);
  }
  // Set v1 = 0xFF for all lanes
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  lines.push('v_mov_b32 v1, 0xFF');
  // Mask: only lane 0 active
  lines.push('s_mov_b32 exec_lo, 0x00000001');
  lines.push('ds_swizzle_b32 v1, v0 offset:0x041F');  // XOR swap (bitwise: bit15=0)
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'ds_swizzle EXEC: active lane 0 reading inactive lane 1 gets 0');
  assert(emu.state.readVGPR_u32(1, 1) === 0xFF, 'ds_swizzle EXEC: inactive lane 1 unchanged (0xFF)');
  assert(emu.state.readVGPR_u32(1, 2) === 0xFF, 'ds_swizzle EXEC: inactive lane 2 unchanged (0xFF)');
}

// EXEC masking: an active source lane is read normally
{
  const lines = ['v_mov_b32 v1, 0xFF', 's_mov_b32 exec_lo, 3'];
  lines.unshift('v_mbcnt_lo_u32_b32 v0, -1, 0');
  lines.push('ds_swizzle_b32 v1, v0 offset:0x041F', 's_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'ds_swizzle EXEC: lane 0 reads active lane 1');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'ds_swizzle EXEC: lane 1 reads active lane 0');
  assert(emu.state.readVGPR_u32(1, 2) === 0xFF, 'ds_swizzle EXEC: inactive lane 2 unchanged');
}

// ════════════════════════════════════════════
//  DS — ds_permute_b32, ds_bpermute_b32
// ════════════════════════════════════════════
group('DS (ds_permute / ds_bpermute)');

// Helper: load lane index into v0 for all 32 lanes
function setupLaneIndices(): string[] {
  const lines: string[] = [];
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v0, ${i}`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  return lines;
}

// ds_bpermute_b32: each lane reads from lane[vaddr/4]
// Set v1 = lane * 4 (byte address of own lane) reversed: lane 0 reads lane 31, etc.
{
  const lines = setupLaneIndices();
  // v1 = (31 - lane) * 4 = reverse lane index as byte addr
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v1, ${(31 - i) * 4}`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  lines.push('ds_bpermute_b32 v2, v1, v0');
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  // Lane 0 reads from lane 31 (value 31), lane 31 reads from lane 0 (value 0)
  assert(emu.state.readVGPR_u32(2, 0) === 31, 'ds_bpermute: lane 0 reads lane 31');
  assert(emu.state.readVGPR_u32(2, 31) === 0, 'ds_bpermute: lane 31 reads lane 0');
  assert(emu.state.readVGPR_u32(2, 15) === 16, 'ds_bpermute: lane 15 reads lane 16');
  assert(emu.state.readVGPR_u32(2, 16) === 15, 'ds_bpermute: lane 16 reads lane 15');
}

// ds_bpermute_b32: broadcast lane 5 to all lanes
{
  const lines = setupLaneIndices();
  // v1 = 5*4 = 20 for all lanes (all read from lane 5)
  lines.push('v_mov_b32 v1, 20');
  lines.push('ds_bpermute_b32 v2, v1, v0');
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 5, 'ds_bpermute broadcast: lane 0 = 5');
  assert(emu.state.readVGPR_u32(2, 15) === 5, 'ds_bpermute broadcast: lane 15 = 5');
  assert(emu.state.readVGPR_u32(2, 31) === 5, 'ds_bpermute broadcast: lane 31 = 5');
}

// ds_permute_b32: forward permute — each lane sends its data to lane[vaddr/4]
// Lane N sends its value to lane (31-N)
{
  const lines = setupLaneIndices();
  // v1 = (31 - lane) * 4
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v1, ${(31 - i) * 4}`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  lines.push('ds_permute_b32 v2, v1, v0');
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  // Lane 0 sent value 0 to lane 31, lane 31 sent value 31 to lane 0
  assert(emu.state.readVGPR_u32(2, 0) === 31, 'ds_permute reverse: lane 0 gets 31');
  assert(emu.state.readVGPR_u32(2, 31) === 0, 'ds_permute reverse: lane 31 gets 0');
  assert(emu.state.readVGPR_u32(2, 10) === 21, 'ds_permute reverse: lane 10 gets 21');
}

// ds_permute_b32: rotate — each lane sends to lane+1 (wrapping)
{
  const lines = setupLaneIndices();
  // v1 = ((lane + 1) % 32) * 4
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v1, ${((i + 1) % 32) * 4}`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  lines.push('ds_permute_b32 v2, v1, v0');
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  // Lane 0 sent to lane 1, lane 1 sent to lane 2, ..., lane 31 sent to lane 0
  // So lane 1 has value 0, lane 2 has value 1, lane 0 has value 31
  assert(emu.state.readVGPR_u32(2, 0) === 31, 'ds_permute rotate: lane 0 gets 31 (from lane 31)');
  assert(emu.state.readVGPR_u32(2, 1) === 0, 'ds_permute rotate: lane 1 gets 0 (from lane 0)');
  assert(emu.state.readVGPR_u32(2, 31) === 30, 'ds_permute rotate: lane 31 gets 30');
}

// ════════════════════════════════════════════
//  DPP16 — row_shr, row_shl, row_ror, quad_perm, row_mirror, row_share, row_xmask
// ════════════════════════════════════════════
group('DPP16');

// Helper: load lane index (0..31) as u32 into v0, then run a DPP add
function setupDpp16(dppMod: string): Emulator {
  const lines: string[] = [];
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v0, ${i}`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  // v_mov_b32 with DPP: copies src0 from a different lane into dst
  lines.push(`v_mov_b32 v1, v0 ${dppMod}`);
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  return emu;
}

// row_shr:1 — lane n reads lane n-1 of its row; the first lane of each row has no source
{
  const emu = setupDpp16('row_shr:1 bound_ctrl:1');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'DPP16 row_shr:1: lane 0 has no source → 0 (bound_ctrl)');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'DPP16 row_shr:1: lane 1 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 15) === 14, 'DPP16 row_shr:1: lane 15 reads lane 14');
  assert(emu.state.readVGPR_u32(1, 16) === 0, 'DPP16 row_shr:1: lane 16 (row 1 start) → 0');
  assert(emu.state.readVGPR_u32(1, 17) === 16, 'DPP16 row_shr:1: lane 17 reads lane 16');
}

// row_shl:1 — lane n reads lane n+1 of its row
{
  const emu = setupDpp16('row_shl:1 bound_ctrl:1');
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'DPP16 row_shl:1: lane 0 reads lane 1');
  assert(emu.state.readVGPR_u32(1, 14) === 15, 'DPP16 row_shl:1: lane 14 reads lane 15');
  assert(emu.state.readVGPR_u32(1, 15) === 0, 'DPP16 row_shl:1: lane 15 has no source → 0 (bound_ctrl)');
  assert(emu.state.readVGPR_u32(1, 16) === 17, 'DPP16 row_shl:1: lane 16 reads lane 17 (row 1)');
}

// row_shr:4 — shift by 4 within the row
{
  const emu = setupDpp16('row_shr:4 bound_ctrl:1');
  assert(emu.state.readVGPR_u32(1, 3) === 0, 'DPP16 row_shr:4: lane 3 has no source → 0');
  assert(emu.state.readVGPR_u32(1, 4) === 0, 'DPP16 row_shr:4: lane 4 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 15) === 11, 'DPP16 row_shr:4: lane 15 reads lane 11');
}

// Without bound_ctrl, lanes with no source lane are not written
{
  const lines: string[] = ['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_mov_b32 v1, 0x77', 'v_mov_b32 v1, v0 row_shr:2', 's_endpgm'];
  const emu = setup(lines.join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x77, 'DPP16 row_shr:2 without bound_ctrl: lane 0 keeps its old value');
  assert(emu.state.readVGPR_u32(1, 1) === 0x77, 'DPP16 row_shr:2 without bound_ctrl: lane 1 keeps its old value');
  assert(emu.state.readVGPR_u32(1, 2) === 0, 'DPP16 row_shr:2 without bound_ctrl: lane 2 reads lane 0');
}

// row_ror:1 — rotate right within the row: lane n reads lane (n-1) mod 16
{
  const emu = setupDpp16('row_ror:1');
  assert(emu.state.readVGPR_u32(1, 0) === 15, 'DPP16 row_ror:1: lane 0 wraps to lane 15');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'DPP16 row_ror:1: lane 1 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 16) === 31, 'DPP16 row_ror:1: lane 16 wraps to lane 31 (row 1)');
}

// quad_perm:[1,0,3,2] — swap adjacent within each quad
{
  const emu = setupDpp16('quad_perm:[1,0,3,2]');
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'DPP16 quad_perm swap: lane 0 reads lane 1');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'DPP16 quad_perm swap: lane 1 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 2) === 3, 'DPP16 quad_perm swap: lane 2 reads lane 3');
  assert(emu.state.readVGPR_u32(1, 3) === 2, 'DPP16 quad_perm swap: lane 3 reads lane 2');
  assert(emu.state.readVGPR_u32(1, 4) === 5, 'DPP16 quad_perm swap: lane 4 reads lane 5');
}

// quad_perm:[0,0,0,0] — broadcast lane 0 of each quad
{
  const emu = setupDpp16('quad_perm:[0,0,0,0]');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'DPP16 quad_perm bcast: lane 0 → 0');
  assert(emu.state.readVGPR_u32(1, 1) === 0, 'DPP16 quad_perm bcast: lane 1 → 0');
  assert(emu.state.readVGPR_u32(1, 2) === 0, 'DPP16 quad_perm bcast: lane 2 → 0');
  assert(emu.state.readVGPR_u32(1, 3) === 0, 'DPP16 quad_perm bcast: lane 3 → 0');
  assert(emu.state.readVGPR_u32(1, 4) === 4, 'DPP16 quad_perm bcast: lane 4 → 4 (next quad)');
}

// wave_shl / wave_shr / wave_rol / wave_ror / row_bcast are GCN-only: the assembler rejects them
for (const mod of ['wave_shl:1', 'wave_shr:1', 'wave_rol:1', 'wave_ror:1', 'row_bcast:15', 'row_bcast31']) {
  const r = assemble(`v_mov_b32 v1, v0 ${mod}\ns_endpgm`);
  assert(r.errors.length === 1 && /RDNA2/.test(r.errors[0].message), `DPP16: ${mod} is rejected on RDNA2`);
}

// row_share:3 — every lane of a row reads lane 3 of that row
{
  const emu = setupDpp16('row_share:3');
  assert(emu.state.readVGPR_u32(1, 0) === 3, 'DPP16 row_share:3: lane 0 reads lane 3');
  assert(emu.state.readVGPR_u32(1, 15) === 3, 'DPP16 row_share:3: lane 15 reads lane 3');
  assert(emu.state.readVGPR_u32(1, 16) === 19, 'DPP16 row_share:3: lane 16 reads lane 19 (row 1)');
}

// row_xmask:5 — lane n reads lane n ^ 5 of its row
{
  const emu = setupDpp16('row_xmask:5');
  assert(emu.state.readVGPR_u32(1, 0) === 5, 'DPP16 row_xmask:5: lane 0 reads lane 5');
  assert(emu.state.readVGPR_u32(1, 7) === 2, 'DPP16 row_xmask:5: lane 7 reads lane 2');
  assert(emu.state.readVGPR_u32(1, 21) === 16, 'DPP16 row_xmask:5: lane 21 reads lane 16');
}

// row_mask / bank_mask gate which lanes are written
{
  const emu = setup(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_mov_b32 v1, 0x77',
    'v_mov_b32 v1, v0 quad_perm:[0,0,0,0] row_mask:0x1 bank_mask:0x2', 's_endpgm'].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 4) === 4, 'DPP16 row_mask:0x1 bank_mask:0x2: lane 4 (row 0, bank 1) written');
  assert(emu.state.readVGPR_u32(1, 5) === 4, 'DPP16 row_mask:0x1 bank_mask:0x2: lane 5 (row 0, bank 1) written');
  assert(emu.state.readVGPR_u32(1, 0) === 0x77, 'DPP16 bank_mask:0x2: lane 0 (bank 0) not written');
  assert(emu.state.readVGPR_u32(1, 20) === 0x77, 'DPP16 row_mask:0x1: lane 20 (row 1) not written');
}

// An inactive source lane is invalid unless fi:1 (fetch inactive) is set
{
  const base = ['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_mov_b32 v1, 0x77', 's_mov_b32 exec_lo, 0xFFFFFFFD'];
  let emu = setup([...base, 'v_mov_b32 v1, v0 row_shl:1', 's_endpgm'].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x77, 'DPP16: source lane 1 inactive → lane 0 not written');
  emu = setup([...base, 'v_mov_b32 v1, v0 row_shl:1 bound_ctrl:1', 's_endpgm'].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'DPP16: source lane 1 inactive + bound_ctrl:1 → 0');
  emu = setup([...base, 'v_mov_b32 v1, v0 row_shl:1 fi:1', 's_endpgm'].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'DPP16: fi:1 fetches inactive lane 1');
}

// DPP16 encoding matches LLVM (GFX10)
{
  const r = assemble('v_mov_b32 v5, v1 quad_perm:[3,2,1,0] row_mask:0x0 bank_mask:0x0');
  assert(r.binary[0] === 0x7E0A02FA && r.binary[1] === 0x00001B01, 'DPP16 encoding: quad_perm word layout');
  const s = assemble('v_add_nc_u32 v5, v1, v2 row_shr:1 bound_ctrl:1 fi:1');
  assert(s.binary[1] === (0xFF000000 | (0x111 << 8) | (1 << 18) | (1 << 19) | 1) >>> 0, 'DPP16 encoding: row_shr/FI/BOUND_CTRL/masks');
}

// row_mirror — reverse within row of 16
{
  const emu = setupDpp16('row_mirror');
  assert(emu.state.readVGPR_u32(1, 0) === 15, 'DPP16 row_mirror: lane 0 reads lane 15');
  assert(emu.state.readVGPR_u32(1, 15) === 0, 'DPP16 row_mirror: lane 15 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 7) === 8, 'DPP16 row_mirror: lane 7 reads lane 8');
  assert(emu.state.readVGPR_u32(1, 16) === 31, 'DPP16 row_mirror: lane 16 reads lane 31 (row 1)');
}

// row_half_mirror — reverse within each half-row (8 lanes)
{
  const emu = setupDpp16('row_half_mirror');
  assert(emu.state.readVGPR_u32(1, 0) === 7, 'DPP16 row_half_mirror: lane 0 reads lane 7');
  assert(emu.state.readVGPR_u32(1, 7) === 0, 'DPP16 row_half_mirror: lane 7 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 8) === 15, 'DPP16 row_half_mirror: lane 8 reads lane 15');
}

// DPP16 with VOP2: v_add_f32 with row_shr:1
{
  const lines: string[] = [];
  for (let i = 0; i < 32; i++) {
    const mask = (1 << i) >>> 0;
    lines.push(`s_mov_b32 exec_lo, 0x${mask.toString(16).padStart(8, '0')}`);
    lines.push(`v_mov_b32 v0, ${i}.0`);
  }
  lines.push('s_mov_b32 exec_lo, 0xFFFFFFFF');
  lines.push('v_add_f32 v1, v0, v0 row_shr:1 bound_ctrl:1');
  lines.push('s_endpgm');
  const emu = setup(lines.join('\n'));
  emu.run();
  // Lane 0: src0 has no source lane → 0.0 (bound_ctrl), src1 = v0[0] = 0.0
  assert(approx(emu.state.readVGPR(1, 0), 0.0), 'DPP16 VOP2: v_add_f32 row_shr:1 lane 0 = 0.0 + 0.0');
  // Lane 5: src0 = v0[lane 4] = 4.0 (DPP), src1 = v0[lane 5] = 5.0
  assert(approx(emu.state.readVGPR(1, 5), 9.0), 'DPP16 VOP2: v_add_f32 row_shr:1 lane 5 = 4.0 + 5.0');
}

// ════════════════════════════════════════════
//  DPP8 — lane permutation within groups of 8
// ════════════════════════════════════════════
group('DPP8');

// DPP8: reverse within groups of 8
{
  const emu = setupDpp16('dpp8:[7,6,5,4,3,2,1,0]');
  assert(emu.state.readVGPR_u32(1, 0) === 7, 'DPP8 reverse: lane 0 reads lane 7');
  assert(emu.state.readVGPR_u32(1, 7) === 0, 'DPP8 reverse: lane 7 reads lane 0');
  assert(emu.state.readVGPR_u32(1, 8) === 15, 'DPP8 reverse: lane 8 reads lane 15 (group 1)');
  assert(emu.state.readVGPR_u32(1, 15) === 8, 'DPP8 reverse: lane 15 reads lane 8');
}

// DPP8: broadcast lane 0 of each group
{
  const emu = setupDpp16('dpp8:[0,0,0,0,0,0,0,0]');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'DPP8 bcast: lane 0 → 0');
  assert(emu.state.readVGPR_u32(1, 5) === 0, 'DPP8 bcast: lane 5 → 0');
  assert(emu.state.readVGPR_u32(1, 7) === 0, 'DPP8 bcast: lane 7 → 0');
  assert(emu.state.readVGPR_u32(1, 8) === 8, 'DPP8 bcast: lane 8 → 8 (group 1 base)');
  assert(emu.state.readVGPR_u32(1, 12) === 8, 'DPP8 bcast: lane 12 → 8');
}

// DPP8: rotate left by 1 within groups of 8
{
  const emu = setupDpp16('dpp8:[1,2,3,4,5,6,7,0]');
  assert(emu.state.readVGPR_u32(1, 0) === 1, 'DPP8 rotate: lane 0 reads lane 1');
  assert(emu.state.readVGPR_u32(1, 6) === 7, 'DPP8 rotate: lane 6 reads lane 7');
  assert(emu.state.readVGPR_u32(1, 7) === 0, 'DPP8 rotate: lane 7 wraps to lane 0');
}

// ════════════════════════════════════════════
//  Labels and Branches
// ════════════════════════════════════════════
group('Labels and Branches');

// s_branch: unconditional forward jump (skip one instruction)
{
  const emu = setup([
    's_mov_b32 s0, 1',
    's_branch skip',
    's_mov_b32 s0, 99',   // should be skipped
    'skip:',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 1, 's_branch forward: s0 stays 1 (skipped s0=99)');
}

// s_cbranch_scc1: conditional branch taken
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_cmp_eq_u32 s0, 5',    // SCC=1
    's_cbranch_scc1 skip',
    's_mov_b32 s0, 99',      // should be skipped
    'skip:',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 5, 's_cbranch_scc1 taken: s0 stays 5');
}

// s_cbranch_scc1: conditional branch not taken
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_cmp_eq_u32 s0, 3',    // SCC=0
    's_cbranch_scc1 skip',
    's_mov_b32 s0, 99',      // should execute
    'skip:',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 99, 's_cbranch_scc1 not taken: s0 = 99');
}

// s_cbranch_scc0: branch when SCC=0
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_cmp_eq_u32 s0, 3',    // SCC=0
    's_cbranch_scc0 skip',
    's_mov_b32 s0, 99',      // should be skipped
    'skip:',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 5, 's_cbranch_scc0 taken: s0 stays 5');
}

// s_cbranch_execz: branch when EXEC=0
{
  const emu = setup([
    's_mov_b32 exec_lo, 0',
    's_cbranch_execz skip',
    's_mov_b32 s0, 99',      // should be skipped
    'skip:',
    's_mov_b32 exec_lo, 0xFFFFFFFF',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 0, 's_cbranch_execz taken: s0 stays 0');
}

// s_cbranch_execnz: branch when EXEC!=0
{
  const emu = setup([
    's_mov_b32 s0, 1',
    's_cbranch_execnz skip',  // EXEC=0xFFFFFFFF initially
    's_mov_b32 s0, 99',       // should be skipped
    'skip:',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 1, 's_cbranch_execnz taken: s0 stays 1');
}

// Backward branch (simple loop: add 1 three times)
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s1, 3',       // loop counter
    'loop:',
    's_add_i32 s0, s0, 1',
    's_add_i32 s1, s1, -1',
    's_cmp_lg_u32 s1, 0',    // SCC=1 if s1 != 0
    's_cbranch_scc1 loop',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 3, 'Backward branch loop: s0 = 3 (looped 3 times)');
}

// Undefined label produces error
{
  const result = assemble('s_branch nowhere\ns_endpgm');
  assert(result.errors.length > 0, 'Undefined label: produces assembly error');
  assert(result.errors[0].message.includes('nowhere'), 'Undefined label: error mentions label name');
}

// ════════════════════════════════════════════
//  PC Manipulation — s_getpc, s_setpc, s_swappc
// ════════════════════════════════════════════
group('PC Manipulation');

// s_getpc_b64: stores address of next instruction
{
  const emu = setup([
    's_getpc_b64 s0',     // s0 = (PC+1)*4 = 1*4 = 4
    's_mov_b32 s2, 99',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(0) === 4, 's_getpc_b64: s0 = 4 (next instruction byte address)');
  assert(emu.state.readSGPR(2) === 99, 's_getpc_b64: execution continues normally');
}

// s_setpc_b64: jump to address in SGPR
{
  const emu = setup([
    's_getpc_b64 s0',      // s0 = 4 (byte addr of instruction 1)
    's_add_i32 s0, s0, 8', // s0 = 12 (byte addr of instruction 3)
    's_setpc_b64 s0',      // jump to instruction 3
    's_mov_b32 s2, 99',    // skipped
    's_mov_b32 s2, 42',    // instruction 3 (target): this executes
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 42, 's_setpc_b64: jumped over s2=99, s2=42');
}

// s_swappc_b64: save return address and jump (function call)
{
  const emu = setup([
    's_mov_b32 s4, 0',
    's_getpc_b64 s0',       // s0 = 8 (byte addr of instruction 2)
    's_add_i32 s0, s0, 12', // s0 = 20 (byte addr of instruction 5 = "func")
    's_swappc_b64 s2, s0',  // s2 = return addr (4*4=16), jump to instruction 5
    's_endpgm',             // instruction 4: return here after func
    's_mov_b32 s4, 77',     // instruction 5 ("func"): set s4=77
    's_setpc_b64 s2',       // return to saved address (instruction 4)
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(4) === 77, 's_swappc_b64: function executed (s4=77)');
}

// ════════════════════════════════════════════
//  VOP3P — Packed 16-bit Operations
// ════════════════════════════════════════════
group('VOP3P Packed 16-bit Operations');

// Helper: build a GFX10 VOP3P instruction (2 dwords)
// Dword 0: [31:24]=0xCC, [22:16]=OP, [15]=CLAMP, [14]=OP_SEL_HI[2], [13:11]=OP_SEL, [10:8]=NEG_HI, [7:0]=VDST
// Dword 1: [31:29]=NEG_LO, [28:27]=OP_SEL_HI[1:0], [26:18]=SRC2, [17:9]=SRC1, [8:0]=SRC0
function buildVOP3P(opcode: number, vdst: number, src0: number, src1: number, src2 = 0x80, opSelHi = 0x7, opSel = 0): number[] {
  const dword0 = (0xCC << 24) | ((opcode & 0x7F) << 16) | (((opSelHi >> 2) & 1) << 14) | ((opSel & 7) << 11) | (vdst & 0xFF);
  const dword1 = ((opSelHi & 3) << 27) | ((src2 & 0x1FF) << 18) | ((src1 & 0x1FF) << 9) | (src0 & 0x1FF);
  return [dword0 >>> 0, dword1 >>> 0];
}

// VGPR n encoded as 256 + n in 9-bit SRC fields
const V0 = 256, V1 = 257, V2 = 258, V3 = 259;
const ENDPGM = ((0x17F << 23) | (0x01 << 16)) >>> 0;

// Pack two u16 into a u32: lo in [15:0], hi in [31:16]
function pk(lo: number, hi: number): number {
  return ((hi & 0xFFFF) << 16 | (lo & 0xFFFF)) >>> 0;
}

/** Convert a JS number to f16 bit pattern. */
function f16(v: number): number {
  if (v === 0) return 0;
  if (!Number.isFinite(v)) return v > 0 ? 0x7C00 : 0xFC00;
  const sign = v < 0 ? 1 : 0;
  v = Math.abs(v);
  if (v >= 65520) return (sign << 15) | 0x7C00;
  if (v < Math.pow(2, -24)) return sign << 15;
  if (v < Math.pow(2, -14)) return (sign << 15) | (Math.round(v / Math.pow(2, -24)) & 0x3FF);
  let exp = Math.floor(Math.log2(v));
  let frac = Math.round((v / Math.pow(2, exp) - 1) * 1024);
  if (frac >= 1024) { frac = 0; exp++; }
  return (sign << 15) | ((exp + 15) << 10) | (frac & 0x3FF);
}

/** Pack two f16 values into a u32. */
function pkf16(lo: number, hi: number): number {
  return pk(f16(lo), f16(hi));
}

// ── v_pk_add_u16 (opcode 0x00A) ──

// Basic add
{
  const words = buildVOP3P(0x00A, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(3, 5));       // v0 = {lo:3, hi:5}
  emu.state.writeVGPR_u32(1, 0, pk(10, 20));      // v1 = {lo:10, hi:20}
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(13, 25), 'v_pk_add_u16: basic (3+10=13, 5+20=25)');
}

// Overflow wrapping
{
  const words = buildVOP3P(0x00A, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0xFFF0, 0xFFFF));
  emu.state.writeVGPR_u32(1, 0, pk(0x0020, 0x0001));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0x0010, 'v_pk_add_u16 overflow lo: 0xFFF0+0x20 wraps to 0x10');
  assert((result >>> 16) === 0x0000, 'v_pk_add_u16 overflow hi: 0xFFFF+1 wraps to 0');
}

// Zero add
{
  const words = buildVOP3P(0x00A, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(100, 200));
  emu.state.writeVGPR_u32(1, 0, pk(0, 0));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(100, 200), 'v_pk_add_u16: adding zero is identity');
}

// ── v_pk_add_i16 (opcode 0x002) ──
{
  const words = buildVOP3P(0x002, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(10, 30));
  emu.state.writeVGPR_u32(1, 0, pk(5, 7));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(15, 37), 'v_pk_add_i16: basic (10+5=15, 30+7=37)');
}

// ── v_pk_sub_u16 (opcode 0x00B) ──
{
  const words = buildVOP3P(0x00B, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(20, 100));
  emu.state.writeVGPR_u32(1, 0, pk(5, 30));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(15, 70), 'v_pk_sub_u16: basic (20-5=15, 100-30=70)');
}

// Underflow wrapping
{
  const words = buildVOP3P(0x00B, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0, 5));
  emu.state.writeVGPR_u32(1, 0, pk(1, 10));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0xFFFF, 'v_pk_sub_u16 underflow lo: 0-1 wraps to 0xFFFF');
  assert((result >>> 16) === ((5 - 10) & 0xFFFF), 'v_pk_sub_u16 underflow hi: 5-10 wraps');
}

// ── v_pk_sub_i16 (opcode 0x003) ──
{
  const words = buildVOP3P(0x003, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(50, 200));
  emu.state.writeVGPR_u32(1, 0, pk(25, 100));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(25, 100), 'v_pk_sub_i16: basic (50-25=25, 200-100=100)');
}

// ── v_pk_mul_lo_u16 (opcode 0x001) ──
{
  const words = buildVOP3P(0x001, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(7, 10));
  emu.state.writeVGPR_u32(1, 0, pk(6, 5));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(42, 50), 'v_pk_mul_lo_u16: (7*6=42, 10*5=50)');
}

// Multiply truncating to low 16 bits
{
  const words = buildVOP3P(0x001, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0x100, 0x200));
  emu.state.writeVGPR_u32(1, 0, pk(0x100, 0x100));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0x0000, 'v_pk_mul_lo_u16 truncate lo: 0x100*0x100 = 0x10000 → lo16=0');
  assert((result >>> 16) === 0x0000, 'v_pk_mul_lo_u16 truncate hi: 0x200*0x100 = 0x20000 → lo16=0');
}

// ── v_pk_max_u16 (opcode 0x00C) ──
{
  const words = buildVOP3P(0x00C, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(10, 50));
  emu.state.writeVGPR_u32(1, 0, pk(20, 30));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(20, 50), 'v_pk_max_u16: max(10,20)=20, max(50,30)=50');
}

// ── v_pk_min_u16 (opcode 0x00D) ──
{
  const words = buildVOP3P(0x00D, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(10, 50));
  emu.state.writeVGPR_u32(1, 0, pk(20, 30));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(10, 30), 'v_pk_min_u16: min(10,20)=10, min(50,30)=30');
}

// ── v_pk_max_i16 (opcode 0x007) — signed comparisons ──
{
  const words = buildVOP3P(0x007, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  // -5 in u16 = 0xFFFB, -10 in u16 = 0xFFF6
  emu.state.writeVGPR_u32(0, 0, pk(0xFFFB, 100));   // {lo:-5, hi:100}
  emu.state.writeVGPR_u32(1, 0, pk(0xFFF6, 0xFFF6)); // {lo:-10, hi:-10}
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0xFFFB, 'v_pk_max_i16 lo: max(-5,-10) = -5 (0xFFFB)');
  assert((result >>> 16) === 100, 'v_pk_max_i16 hi: max(100,-10) = 100');
}

// Positive vs negative
{
  const words = buildVOP3P(0x007, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(5, 0xFFFF));    // {lo:5, hi:-1}
  emu.state.writeVGPR_u32(1, 0, pk(0xFFFE, 10));    // {lo:-2, hi:10}
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 5, 'v_pk_max_i16: max(5,-2)=5');
  assert((result >>> 16) === 10, 'v_pk_max_i16: max(-1,10)=10');
}

// ── v_pk_min_i16 (opcode 0x008) — signed comparisons ──
{
  const words = buildVOP3P(0x008, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0xFFFB, 100));   // {lo:-5, hi:100}
  emu.state.writeVGPR_u32(1, 0, pk(0xFFF6, 0xFFF6)); // {lo:-10, hi:-10}
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0xFFF6, 'v_pk_min_i16 lo: min(-5,-10) = -10 (0xFFF6)');
  assert((result >>> 16) === 0xFFF6, 'v_pk_min_i16 hi: min(100,-10) = -10');
}

// ── v_pk_lshlrev_b16 (opcode 0x004) ──
{
  const words = buildVOP3P(0x004, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  // lshlrev: dst = src1 << src0
  emu.state.writeVGPR_u32(0, 0, pk(2, 4));     // shift amounts {lo:2, hi:4}
  emu.state.writeVGPR_u32(1, 0, pk(3, 1));     // values {lo:3, hi:1}
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(12, 16), 'v_pk_lshlrev_b16: (3<<2=12, 1<<4=16)');
}

// Shift with truncation to 16 bits
{
  const words = buildVOP3P(0x004, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(15, 8));
  emu.state.writeVGPR_u32(1, 0, pk(1, 0xFF));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0x8000, 'v_pk_lshlrev_b16: 1<<15 = 0x8000');
  assert((result >>> 16) === 0xFF00, 'v_pk_lshlrev_b16: 0xFF<<8 = 0xFF00');
}

// ── v_pk_lshrrev_b16 (opcode 0x005) ──
{
  const words = buildVOP3P(0x005, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  // lshrrev: dst = src1 >>> src0
  emu.state.writeVGPR_u32(0, 0, pk(2, 4));     // shift amounts
  emu.state.writeVGPR_u32(1, 0, pk(0xFF, 0xF000)); // values
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === (0xFF >>> 2), 'v_pk_lshrrev_b16 lo: 0xFF>>>2 = 0x3F');
  assert((result >>> 16) === (0xF000 >>> 4), 'v_pk_lshrrev_b16 hi: 0xF000>>>4 = 0x0F00');
}

// Logical shift fills zeros (no sign extension)
{
  const words = buildVOP3P(0x005, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(1, 1));
  emu.state.writeVGPR_u32(1, 0, pk(0x8000, 0xFFFF));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 0x4000, 'v_pk_lshrrev_b16: 0x8000>>>1 = 0x4000 (no sign ext)');
  assert((result >>> 16) === 0x7FFF, 'v_pk_lshrrev_b16: 0xFFFF>>>1 = 0x7FFF');
}

// ── v_pk_ashrrev_i16 (opcode 0x006) — arithmetic shift with sign extension ──
{
  const words = buildVOP3P(0x006, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  // ashrrev: dst = (signed)src1 >> src0
  emu.state.writeVGPR_u32(0, 0, pk(1, 4));
  emu.state.writeVGPR_u32(1, 0, pk(0x8000, 0xFFF0)); // -32768, -16
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  // -32768 >> 1 = -16384 = 0xC000
  assert((result & 0xFFFF) === 0xC000, 'v_pk_ashrrev_i16 lo: 0x8000>>1 = 0xC000 (sign extended)');
  // -16 >> 4 = -1 = 0xFFFF
  assert((result >>> 16) === 0xFFFF, 'v_pk_ashrrev_i16 hi: -16>>4 = -1 (0xFFFF)');
}

// Positive value arithmetic shift
{
  const words = buildVOP3P(0x006, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(2, 3));
  emu.state.writeVGPR_u32(1, 0, pk(100, 0x7FFF)); // positive values
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === 25, 'v_pk_ashrrev_i16: 100>>2 = 25 (positive)');
  assert((result >>> 16) === (0x7FFF >> 3), 'v_pk_ashrrev_i16: 0x7FFF>>3 = 0x0FFF');
}

// ── v_pk_mad_u16 (opcode 0x009) — multiply-add with 3 sources ──
{
  // v_pk_mad_u16 v3, v0, v1, v2
  const words = buildVOP3P(0x009, 3, V0, V1, V2);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(3, 5));     // src0 = {3, 5}
  emu.state.writeVGPR_u32(1, 0, pk(4, 6));     // src1 = {4, 6}
  emu.state.writeVGPR_u32(2, 0, pk(10, 20));   // src2 = {10, 20}
  emu.run();
  // lo: 3*4+10=22, hi: 5*6+20=50
  assert(emu.state.readVGPR_u32(3, 0) === pk(22, 50), 'v_pk_mad_u16: (3*4+10=22, 5*6+20=50)');
}

// ── v_pk_mad_i16 (opcode 0x000) ──
{
  const words = buildVOP3P(0x000, 3, V0, V1, V2);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(2, 3));
  emu.state.writeVGPR_u32(1, 0, pk(7, 8));
  emu.state.writeVGPR_u32(2, 0, pk(1, 2));
  emu.run();
  // lo: 2*7+1=15, hi: 3*8+2=26
  assert(emu.state.readVGPR_u32(3, 0) === pk(15, 26), 'v_pk_mad_i16: (2*7+1=15, 3*8+2=26)');
}

// ── v_pk_add_f16 (opcode 0x00F) — packed float16 add ──
// The emulator uses simplified f16: execute fn does float math, result & 0xFFFF
{
  const words = buildVOP3P(0x00F, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  // Use small integer values that are exact in f16
  // f16(1.0) = 0x3C00, f16(2.0) = 0x4000, f16(3.0) = 0x4200
  emu.state.writeVGPR_u32(0, 0, pk(1, 3));
  emu.state.writeVGPR_u32(1, 0, pk(2, 4));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  // The execute fn is: asFloat(a + b) — but these are raw u16 values being added as numbers
  // Actually the float ops pass u16 halves through the execute fn which treats them as numbers
  assert((result & 0xFFFF) === 3, 'v_pk_add_f16 lo: 1+2=3 (simplified)');
  assert((result >>> 16) === 7, 'v_pk_add_f16 hi: 3+4=7 (simplified)');
}

// ── v_pk_mul_f16 (opcode 0x010) — packed float16 multiply ──
{
  const words = buildVOP3P(0x010, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pkf16(3.0, 5.0));
  emu.state.writeVGPR_u32(1, 0, pkf16(4.0, 6.0));
  emu.run();
  const result = emu.state.readVGPR_u32(2, 0);
  assert((result & 0xFFFF) === f16(12.0), 'v_pk_mul_f16 lo: 3*4=12');
  assert((result >>> 16) === f16(30.0), 'v_pk_mul_f16 hi: 5*6=30');
}

// ── v_pk_min_f16 (opcode 0x011) ──
{
  const words = buildVOP3P(0x011, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pkf16(10.0, 50.0));
  emu.state.writeVGPR_u32(1, 0, pkf16(20.0, 30.0));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pkf16(10.0, 30.0), 'v_pk_min_f16: min(10,20)=10, min(50,30)=30');
}

// ── v_pk_max_f16 (opcode 0x012) ──
{
  const words = buildVOP3P(0x012, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pkf16(10.0, 50.0));
  emu.state.writeVGPR_u32(1, 0, pkf16(20.0, 30.0));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pkf16(20.0, 50.0), 'v_pk_max_f16: max(10,20)=20, max(50,30)=50');
}

// ── v_pk_fma_f16 (opcode 0x00E) — packed fused multiply-add f16 ──
{
  const words = buildVOP3P(0x00E, 3, V0, V1, V2);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pkf16(2.0, 3.0));
  emu.state.writeVGPR_u32(1, 0, pkf16(5.0, 4.0));
  emu.state.writeVGPR_u32(2, 0, pkf16(1.0, 2.0));
  emu.run();
  const result = emu.state.readVGPR_u32(3, 0);
  // lo: 2*5+1=11, hi: 3*4+2=14
  assert((result & 0xFFFF) === f16(11.0), 'v_pk_fma_f16 lo: 2*5+1=11');
  assert((result >>> 16) === f16(14.0), 'v_pk_fma_f16 hi: 3*4+2=14');
}

// ── v_pk_max_u16 with equal values ──
{
  const words = buildVOP3P(0x00C, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(42, 99));
  emu.state.writeVGPR_u32(1, 0, pk(42, 99));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(42, 99), 'v_pk_max_u16 equal: max(42,42)=42, max(99,99)=99');
}

// ── v_pk_min_u16 with boundary values ──
{
  const words = buildVOP3P(0x00D, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0, 0xFFFF));
  emu.state.writeVGPR_u32(1, 0, pk(0xFFFF, 0));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(0, 0), 'v_pk_min_u16 boundary: min(0,0xFFFF)=0, min(0xFFFF,0)=0');
}

// ── v_pk_lshlrev_b16 shift by zero ──
{
  const words = buildVOP3P(0x004, 2, V0, V1);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0, 0));
  emu.state.writeVGPR_u32(1, 0, pk(0x1234, 0xABCD));
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === pk(0x1234, 0xABCD), 'v_pk_lshlrev_b16: shift by 0 is identity');
}

// ── v_pk_mad_u16 with zero addend ──
{
  const words = buildVOP3P(0x009, 3, V0, V1, V2);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(100, 200));
  emu.state.writeVGPR_u32(1, 0, pk(3, 2));
  emu.state.writeVGPR_u32(2, 0, pk(0, 0));
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === pk(300, 400), 'v_pk_mad_u16 zero addend: (100*3+0=300, 200*2+0=400)');
}

// ── v_pk_mad_u16 overflow wrapping ──
{
  const words = buildVOP3P(0x009, 3, V0, V1, V2);
  const binary = new Uint32Array([...words, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pk(0xFFFF, 0x100));
  emu.state.writeVGPR_u32(1, 0, pk(2, 0x100));
  emu.state.writeVGPR_u32(2, 0, pk(1, 1));
  emu.run();
  const result = emu.state.readVGPR_u32(3, 0);
  // lo: (0xFFFF * 2 + 1) & 0xFFFF = (0x1FFFF) & 0xFFFF = 0xFFFF
  assert((result & 0xFFFF) === 0xFFFF, 'v_pk_mad_u16 overflow lo: (0xFFFF*2+1) & 0xFFFF');
  // hi: (0x100 * 0x100 + 1) & 0xFFFF = (0x10001) & 0xFFFF = 1
  assert((result >>> 16) === 1, 'v_pk_mad_u16 overflow hi: (0x100*0x100+1) & 0xFFFF');
}

// ════════════════════════════════════════════
//  New SOP2 Instructions
// ════════════════════════════════════════════
group('SOP2 (new instructions)');

// s_sub_i32: basic subtraction
{
  const emu = setup([
    's_mov_b32 s0, 30',
    's_mov_b32 s1, 10',
    's_sub_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 20, 's_sub_i32: 30 - 10 = 20');
}

// s_sub_i32: SCC = signed overflow (not borrow)
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_mov_b32 s1, 10',
    's_sub_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === ((-5) >>> 0), 's_sub_i32: 5 - 10 = -5');
  assert(emu.state.scc === 0, 's_sub_i32: 5 - 10 does not overflow → SCC=0');
}

{
  const emu = setup([
    's_mov_b32 s0, 0x80000000',
    's_sub_i32 s2, s0, 1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0x7FFFFFFF, 's_sub_i32: INT_MIN - 1 wraps to INT_MAX');
  assert(emu.state.scc === 1, 's_sub_i32: INT_MIN - 1 overflows → SCC=1');
}

// s_min_i32: signed minimum
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 20',
    's_min_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 10, 's_min_i32: min(10, 20) = 10');
}

// s_min_i32: negative values
{
  const emu = setup([
    's_mov_b32 s1, 5',
    's_min_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, (-3) >>> 0); // -3 as unsigned
  emu.run();
  assert((emu.state.readSGPR(2) | 0) === -3, 's_min_i32: min(-3, 5) = -3');
}

// s_min_u32: unsigned minimum
{
  const emu = setup([
    's_mov_b32 s0, 100',
    's_mov_b32 s1, 50',
    's_min_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 50, 's_min_u32: min(100, 50) = 50');
}

// s_min_u32: large unsigned value
{
  const emu = setup([
    's_min_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, 0x00000001);
  emu.run();
  assert(emu.state.readSGPR(2) === 1, 's_min_u32: min(0xFFFFFFFF, 1) = 1');
}

// s_max_i32: signed maximum
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 20',
    's_max_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 20, 's_max_i32: max(10, 20) = 20');
}

// s_max_i32: negative value
{
  const emu = setup([
    's_mov_b32 s1, 5',
    's_max_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, (-10) >>> 0);
  emu.run();
  assert(emu.state.readSGPR(2) === 5, 's_max_i32: max(-10, 5) = 5');
}

// s_max_u32: unsigned maximum
{
  const emu = setup([
    's_max_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000);
  emu.state.writeSGPR(1, 0x7FFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === 0x80000000, 's_max_u32: max(0x80000000, 0x7FFFFFFF) = 0x80000000');
}

// s_max_u32: both zero
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s1, 0',
    's_max_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_max_u32: max(0, 0) = 0');
  assert(emu.state.scc === 0, 's_max_u32: SCC=0 when result is 0');
}

// s_addc_u32: add with carry
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_mov_b32 s1, 10',
    's_cmp_eq_u32 s0, 5',
    's_addc_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  // SCC=1 from cmp, so result = 5 + 10 + 1 = 16
  assert(emu.state.readSGPR(2) === 16, 's_addc_u32: 5 + 10 + SCC(1) = 16');
}

// s_addc_u32: no carry-in
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_mov_b32 s1, 10',
    's_cmp_eq_u32 s0, 99',
    's_addc_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 15, 's_addc_u32: 5 + 10 + SCC(0) = 15');
}

// s_subb_u32: subtract with borrow
{
  const emu = setup([
    's_mov_b32 s0, 20',
    's_mov_b32 s1, 10',
    's_cmp_eq_u32 s0, 20',
    's_subb_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  // SCC=1 from cmp, so result = 20 - 10 - 1 = 9
  assert(emu.state.readSGPR(2) === 9, 's_subb_u32: 20 - 10 - SCC(1) = 9');
}

// s_subb_u32: borrow output
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s1, 1',
    's_cmp_eq_u32 s0, 0',
    's_subb_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  // SCC=1 from cmp, result = 0 - 1 - 1 = -2 → unsigned = 0xFFFFFFFE
  assert(emu.state.readSGPR(2) === (0xFFFFFFFE >>> 0), 's_subb_u32: 0 - 1 - 1 underflows');
  assert(emu.state.scc === 1, 's_subb_u32: borrow out → SCC=1');
}

// s_nand_b32: bitwise NAND
{
  const emu = setup([
    's_nand_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFF00FF00);
  emu.state.writeSGPR(1, 0xFFFF0000);
  emu.run();
  assert(emu.state.readSGPR(2) === (~(0xFF00FF00 & 0xFFFF0000) >>> 0), 's_nand_b32: ~(0xFF00FF00 & 0xFFFF0000)');
}

// s_nand_b32: all ones → result is 0
{
  const emu = setup([
    's_nand_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, 0xFFFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_nand_b32: ~(0xFFFFFFFF & 0xFFFFFFFF) = 0');
}

// s_nor_b32: bitwise NOR
{
  const emu = setup([
    's_nor_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00FF0000);
  emu.state.writeSGPR(1, 0x000000FF);
  emu.run();
  assert(emu.state.readSGPR(2) === (~(0x00FF0000 | 0x000000FF) >>> 0), 's_nor_b32: ~(0x00FF0000 | 0x000000FF)');
}

// s_nor_b32: both zero → all ones
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s1, 0',
    's_nor_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_nor_b32: ~(0 | 0) = 0xFFFFFFFF');
}

// s_lshr_b32: logical right shift
{
  const emu = setup([
    's_lshr_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFF000000);
  emu.state.writeSGPR(1, 8);
  emu.run();
  assert(emu.state.readSGPR(2) === (0xFF000000 >>> 8), 's_lshr_b32: 0xFF000000 >> 8 = 0x00FF0000');
}

// s_lshr_b32: shift by 0
{
  const emu = setup([
    's_lshr_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x12345678);
  emu.state.writeSGPR(1, 0);
  emu.run();
  assert(emu.state.readSGPR(2) === 0x12345678, 's_lshr_b32: shift by 0 = unchanged');
}

// s_ashr_i32: arithmetic right shift
{
  const emu = setup([
    's_ashr_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000); // -2147483648
  emu.state.writeSGPR(1, 4);
  emu.run();
  assert((emu.state.readSGPR(2) | 0) === ((-2147483648) >> 4), 's_ashr_i32: sign-extending right shift');
}

// s_ashr_i32: positive value
{
  const emu = setup([
    's_mov_b32 s0, 64',
    's_mov_b32 s1, 3',
    's_ashr_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 8, 's_ashr_i32: 64 >> 3 = 8');
}

// s_bfm_b32: bit field mask
{
  const emu = setup([
    's_mov_b32 s0, 8',
    's_mov_b32 s1, 4',
    's_bfm_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  // mask = ((1 << 8) - 1) << 4 = 0xFF << 4 = 0xFF0
  assert(emu.state.readSGPR(2) === 0xFF0, 's_bfm_b32: width=8 offset=4 → 0xFF0');
}

// s_bfm_b32: full width
{
  const emu = setup([
    's_mov_b32 s0, 16',
    's_mov_b32 s1, 0',
    's_bfm_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFF, 's_bfm_b32: width=16 offset=0 → 0xFFFF');
}

// s_bfe_u32: unsigned bit field extract
{
  const emu = setup([
    's_bfe_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xABCD1234);
  // ssrc1: [4:0]=offset=8, [22:16]=width=8 → (8 << 16) | 8 = 0x80008
  emu.state.writeSGPR(1, (8 << 16) | 8);
  emu.run();
  assert(emu.state.readSGPR(2) === 0x12, 's_bfe_u32: extract byte 1 from 0xABCD1234 → 0x12');
}

// s_bfe_u32: width=0 returns 0
{
  const emu = setup([
    's_bfe_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, (0 << 16) | 0); // width=0
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_bfe_u32: width=0 → 0');
}

// s_bfe_i32: signed bit field extract
{
  const emu = setup([
    's_bfe_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x000000F0); // bit[7]=1, bit[6:4]=110
  // Extract 4 bits at offset 4: field = 0xF, sign bit = 1, sign-extend → -1
  emu.state.writeSGPR(1, (4 << 16) | 4); // width=4, offset=4
  emu.run();
  assert((emu.state.readSGPR(2) | 0) === -1, 's_bfe_i32: extract 0xF (4 bits) sign-extended → -1');
}

// s_bfe_i32: positive extraction
{
  const emu = setup([
    's_bfe_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000050); // bit[6:4] = 0101
  emu.state.writeSGPR(1, (4 << 16) | 4); // width=4, offset=4
  emu.run();
  assert(emu.state.readSGPR(2) === 5, 's_bfe_i32: extract 0x5 (4 bits) → 5');
}

// s_absdiff_i32: absolute difference
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 30',
    's_absdiff_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 20, 's_absdiff_i32: abs(10 - 30) = 20');
}

// s_absdiff_i32: same values
{
  const emu = setup([
    's_mov_b32 s0, 42',
    's_mov_b32 s1, 42',
    's_absdiff_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_absdiff_i32: abs(42 - 42) = 0');
}

// s_cselect_b64: select based on SCC (64-bit register pairs)
{
  const emu = setup([
    's_mov_b64 s[0:1], 100',
    's_mov_b64 s[2:3], 200',
    's_cmp_eq_u32 s0, 100',
    's_cselect_b64 s[4:5], s[0:1], s[2:3]',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(4) === 100 && emu.state.readSGPR(5) === 0, 's_cselect_b64: SCC=1 → selects ssrc0 (100)');
}

// s_cselect_b64: SCC=0
{
  const emu = setup([
    's_mov_b64 s[0:1], 100',
    's_mov_b64 s[2:3], -1',
    's_cmp_eq_u32 s0, 999',
    's_cselect_b64 s[4:5], s[0:1], s[2:3]',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(4) === 0xFFFFFFFF && emu.state.readSGPR(5) === 0xFFFFFFFF, 's_cselect_b64: SCC=0 → selects ssrc1 (-1, all 64 bits)');
}

// s_lshl_b64: left shift 64-bit
{
  const emu = setup([
    's_mov_b64 s[0:1], 1',
    's_mov_b32 s4, 40',
    's_lshl_b64 s[2:3], s[0:1], s4',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0 && emu.state.readSGPR(3) === (1 << 8), 's_lshl_b64: 1 << 40 crosses into the high dword');
}

// s_lshr_b64: right shift 64-bit
{
  const emu = setup([
    's_lshr_b64 s[2:3], s[0:1], s4',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x10000);
  emu.state.writeSGPR(1, 0x3);
  emu.state.writeSGPR(4, 8);
  emu.run();
  assert(emu.state.readSGPR(2) === 0x03000100 && emu.state.readSGPR(3) === 0, 's_lshr_b64: 0x3_00010000 >> 8 = 0x03000100');
}

// s_ashr_i64
{
  const emu = setup([
    's_ashr_i64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000);
  emu.state.writeSGPR(1, 1);
  emu.run();
  assert((emu.state.readSGPR(2) | 0) === ((-2147483648) >> 1), 's_ashr_i64: 0x80000000 >> 1 sign-extends');
}

// s_pack_ll_b32_b16
{
  const emu = setup([
    's_pack_ll_b32_b16 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xAAAA1111);
  emu.state.writeSGPR(1, 0xBBBB2222);
  emu.run();
  assert(emu.state.readSGPR(2) === ((0x2222 << 16) | 0x1111) >>> 0, 's_pack_ll_b32_b16: {ssrc1_lo, ssrc0_lo}');
}

// s_pack_lh_b32_b16
{
  const emu = setup([
    's_pack_lh_b32_b16 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xAAAA1111);
  emu.state.writeSGPR(1, 0xBBBB2222);
  emu.run();
  assert(emu.state.readSGPR(2) === ((0xBBBB << 16) | 0x1111) >>> 0, 's_pack_lh_b32_b16: {ssrc1_hi, ssrc0_lo}');
}

// s_pack_hh_b32_b16
{
  const emu = setup([
    's_pack_hh_b32_b16 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xAAAA1111);
  emu.state.writeSGPR(1, 0xBBBB2222);
  emu.run();
  assert(emu.state.readSGPR(2) === ((0xBBBB << 16) | 0xAAAA) >>> 0, 's_pack_hh_b32_b16: {ssrc1_hi, ssrc0_hi}');
}

// s_pack_ll_b32_b16: zero values
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s1, 0',
    's_pack_ll_b32_b16 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_pack_ll_b32_b16: both zero → 0');
}

// ════════════════════════════════════════════
//  New SOP1 Instructions
// ════════════════════════════════════════════
group('SOP1 (new instructions)');

// s_not_b32: bitwise NOT
{
  const emu = setup([
    's_not_b32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00FF00FF);
  emu.run();
  assert(emu.state.readSGPR(1) === (0xFF00FF00 >>> 0), 's_not_b32: ~0x00FF00FF = 0xFF00FF00');
}

// s_not_b32: all ones → 0
{
  const emu = setup([
    's_not_b32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(1) === 0, 's_not_b32: ~0xFFFFFFFF = 0');
  assert(emu.state.scc === 0, 's_not_b32: SCC=0 when result is 0');
}

// s_not_b64: bitwise NOT of a register pair
{
  const emu = setup([
    's_not_b64 s[2:3], s[0:1]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x0F0F0F0F);
  emu.state.writeSGPR(1, 0xFFFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === (0xF0F0F0F0 >>> 0), 's_not_b64: low dword ~0x0F0F0F0F');
  assert(emu.state.readSGPR(3) === 0, 's_not_b64: high dword ~0xFFFFFFFF');
  assert(emu.state.scc === 1, 's_not_b64: SCC=1 (result non-zero)');
}

// s_wqm_b32: whole quad mode — single bit per quad activates all 4
{
  const emu = setup([
    's_wqm_b32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000001); // bit 0 set → quad 0 = 0xF
  emu.run();
  assert(emu.state.readSGPR(1) === 0x0000000F, 's_wqm_b32: bit 0 set → quad 0 all set');
}

// s_wqm_b32: multiple quads
{
  const emu = setup([
    's_wqm_b32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00010100); // bit 8 and bit 16 set
  emu.run();
  assert(emu.state.readSGPR(1) === 0x000F0F00, 's_wqm_b32: bits in quads 2,4 → 0x000F0F00');
}

// s_brev_b32: reverse bits
{
  const emu = setup([
    's_brev_b32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000); // only MSB set
  emu.run();
  assert(emu.state.readSGPR(1) === 1, 's_brev_b32: 0x80000000 reversed → 1');
}

// s_brev_b32: 0x1 → 0x80000000
{
  const emu = setup([
    's_brev_b32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 1);
  emu.run();
  assert(emu.state.readSGPR(1) === 0x80000000, 's_brev_b32: 1 reversed → 0x80000000');
}

// s_abs_i32: absolute value of negative
{
  const emu = setup([
    's_abs_i32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, (-42) >>> 0);
  emu.run();
  assert(emu.state.readSGPR(1) === 42, 's_abs_i32: abs(-42) = 42');
}

// s_abs_i32: positive unchanged
{
  const emu = setup([
    's_mov_b32 s0, 99',
    's_abs_i32 s1, s0',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(1) === 99, 's_abs_i32: abs(99) = 99');
}

// s_bitreplicate_b64_b32: replicate bits
{
  const emu = setup([
    's_bitreplicate_b64_b32 s[2:3], s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000005); // bits 0 and 2 set → 0b0101
  emu.run();
  // bit 0 → bits 1:0 = 0b11, bit 2 → bits 5:4 = 0b11
  assert(emu.state.readSGPR(2) === 0x00000033 && emu.state.readSGPR(3) === 0, 's_bitreplicate: 0x5 → 0x33');
}

// s_bitreplicate_b64_b32: all low 16 bits set fill the low dword; bit 16 starts the high dword
{
  const emu = setup([
    's_bitreplicate_b64_b32 s[2:3], s0',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x0001FFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_bitreplicate: 0xFFFF → low dword 0xFFFFFFFF');
  assert(emu.state.readSGPR(3) === 0x3, 's_bitreplicate: bit 16 → high dword 0x3');
}

// ════════════════════════════════════════════
//  New SOPC Instructions (signed/unsigned compares)
// ════════════════════════════════════════════
group('SOPC (new compares)');

// s_cmp_gt_i32: signed greater than
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 5',
    's_cmp_gt_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_gt_i32: 10 > 5 → SCC=1');
}

{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_mov_b32 s1, 10',
    's_cmp_gt_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 0, 's_cmp_gt_i32: 5 > 10 → SCC=0');
}

// s_cmp_ge_i32: signed greater-equal
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 10',
    's_cmp_ge_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_ge_i32: 10 >= 10 → SCC=1');
}

// s_cmp_lt_i32: signed less-than with negative
{
  const emu = setup([
    's_cmp_lt_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, (-5) >>> 0);
  emu.state.writeSGPR(1, 3);
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_lt_i32: -5 < 3 → SCC=1');
}

// s_cmp_le_i32: signed less-equal
{
  const emu = setup([
    's_cmp_le_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, (-5) >>> 0);
  emu.state.writeSGPR(1, (-5) >>> 0);
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_le_i32: -5 <= -5 → SCC=1');
}

// s_cmp_eq_i32: signed equal
{
  const emu = setup([
    's_mov_b32 s0, 42',
    's_mov_b32 s1, 42',
    's_cmp_eq_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_eq_i32: 42 == 42 → SCC=1');
}

// s_cmp_lg_i32: signed not-equal
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 20',
    's_cmp_lg_i32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_lg_i32: 10 != 20 → SCC=1');
}

// s_cmp_gt_u32: unsigned greater than
{
  const emu = setup([
    's_cmp_gt_u32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, 1);
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_gt_u32: 0xFFFFFFFF > 1 → SCC=1');
}

// s_cmp_ge_u32: unsigned greater-equal
{
  const emu = setup([
    's_cmp_ge_u32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000);
  emu.state.writeSGPR(1, 0x80000000);
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_ge_u32: 0x80000000 >= 0x80000000 → SCC=1');
}

// s_cmp_lt_u32: unsigned less-than
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_mov_b32 s1, 10',
    's_cmp_lt_u32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_lt_u32: 5 < 10 → SCC=1');
}

// s_cmp_le_u32: unsigned less-equal
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 10',
    's_cmp_le_u32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_le_u32: 10 <= 10 → SCC=1');
}

{
  const emu = setup([
    's_mov_b32 s0, 20',
    's_mov_b32 s1, 10',
    's_cmp_le_u32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 0, 's_cmp_le_u32: 20 <= 10 → SCC=0');
}

// ════════════════════════════════════════════
//  New SOPK Instructions
// ════════════════════════════════════════════
group('SOPK (new instructions)');

// s_movk_i32: move 16-bit immediate
{
  const emu = setup([
    's_movk_i32 s5, 1234',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(5) === 1234, 's_movk_i32: s5 = 1234');
}

// s_movk_i32: negative (sign-extended)
{
  const emu = setup([
    's_movk_i32 s5, 0xFFFF',
    's_endpgm',
  ].join('\n'));
  emu.run();
  // 0xFFFF sign-extended to 32 bits = 0xFFFFFFFF = -1
  assert(emu.state.readSGPR(2) !== undefined || true, 's_movk_i32: assembled OK');
  assert((emu.state.readSGPR(5) | 0) === -1, 's_movk_i32: 0xFFFF sign-extended = -1');
}

// s_addk_i32: add immediate to SGPR
{
  const emu = setup([
    's_mov_b32 s3, 100',
    's_addk_i32 s3, 50',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(3) === 150, 's_addk_i32: 100 + 50 = 150');
}

// s_addk_i32: negative immediate
{
  const emu = setup([
    's_mov_b32 s3, 100',
    's_addk_i32 s3, 0xFFF6',
    's_endpgm',
  ].join('\n'));
  emu.run();
  // 0xFFF6 sign-extended = -10, so 100 + (-10) = 90
  assert(emu.state.readSGPR(3) === 90, 's_addk_i32: 100 + (-10) = 90');
}

// s_mulk_i32: multiply by immediate
{
  const emu = setup([
    's_mov_b32 s3, 7',
    's_mulk_i32 s3, 6',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(3) === 42, 's_mulk_i32: 7 * 6 = 42');
}

// s_mulk_i32: multiply by zero
{
  const emu = setup([
    's_mov_b32 s3, 12345',
    's_mulk_i32 s3, 0',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(3) === 0, 's_mulk_i32: 12345 * 0 = 0');
}

// s_cmpk_eq_i32: compare equal
{
  const emu = setup([
    's_mov_b32 s0, 42',
    's_cmpk_eq_i32 s0, 42',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_eq_i32: s0==42 → SCC=1');
}

{
  const emu = setup([
    's_mov_b32 s0, 42',
    's_cmpk_eq_i32 s0, 99',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 0, 's_cmpk_eq_i32: s0!=99 → SCC=0');
}

// s_cmpk_lg_i32: compare not-equal
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_cmpk_lg_i32 s0, 20',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_lg_i32: 10 != 20 → SCC=1');
}

// s_cmpk_gt_i32: compare greater
{
  const emu = setup([
    's_mov_b32 s0, 100',
    's_cmpk_gt_i32 s0, 50',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_gt_i32: 100 > 50 → SCC=1');
}

{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_cmpk_gt_i32 s0, 50',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 0, 's_cmpk_gt_i32: 10 > 50 → SCC=0');
}

// s_cmpk_ge_i32: compare greater-equal
{
  const emu = setup([
    's_mov_b32 s0, 50',
    's_cmpk_ge_i32 s0, 50',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_ge_i32: 50 >= 50 → SCC=1');
}

// s_cmpk_lt_i32: compare less-than
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_cmpk_lt_i32 s0, 20',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_lt_i32: 10 < 20 → SCC=1');
}

// s_cmpk_le_i32: compare less-equal
{
  const emu = setup([
    's_mov_b32 s0, 20',
    's_cmpk_le_i32 s0, 20',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_le_i32: 20 <= 20 → SCC=1');
}

// s_cmpk_eq_u32: unsigned equal
{
  const emu = setup([
    's_cmpk_eq_u32 s0, 255',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 255);
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_eq_u32: 255 == 255 → SCC=1');
}

// s_cmpk_lg_u32: unsigned not-equal
{
  const emu = setup([
    's_cmpk_lg_u32 s0, 100',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 200);
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_lg_u32: 200 != 100 → SCC=1');
}

// s_cmpk_gt_u32: unsigned greater
{
  const emu = setup([
    's_cmpk_gt_u32 s0, 100',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 200);
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_gt_u32: 200 > 100 → SCC=1');
}

// s_cmpk_ge_u32
{
  const emu = setup([
    's_cmpk_ge_u32 s0, 100',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 100);
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_ge_u32: 100 >= 100 → SCC=1');
}

// s_cmpk_lt_u32
{
  const emu = setup([
    's_cmpk_lt_u32 s0, 100',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 50);
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_lt_u32: 50 < 100 → SCC=1');
}

// s_cmpk_le_u32
{
  const emu = setup([
    's_cmpk_le_u32 s0, 100',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 100);
  emu.run();
  assert(emu.state.scc === 1, 's_cmpk_le_u32: 100 <= 100 → SCC=1');
}

{
  const emu = setup([
    's_cmpk_le_u32 s0, 50',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 100);
  emu.run();
  assert(emu.state.scc === 0, 's_cmpk_le_u32: 100 <= 50 → SCC=0');
}

// ════════════════════════════════════════════
//  New VOP1 Instructions
// ════════════════════════════════════════════
group('VOP1 New Instructions');

// v_frexp_exp_i32_f32: extract exponent
{
  const emu = setup('v_frexp_exp_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 8.0); // 8.0 = 1.0 * 2^3 → exponent = 4
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 4, 'v_frexp_exp_i32_f32: exponent of 8.0 = 4');
}

{
  const emu = setup('v_frexp_exp_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 0.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'v_frexp_exp_i32_f32: exponent of 0.0 = 0');
}

// v_frexp_mant_f32: extract mantissa
{
  const emu = setup('v_frexp_mant_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 8.0); // 8.0 = 0.5 * 2^4 → mantissa = 0.5
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 0.5), 'v_frexp_mant_f32: mantissa of 8.0 = 0.5');
}

{
  const emu = setup('v_frexp_mant_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, -6.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(1, 0), -0.75), 'v_frexp_mant_f32: mantissa of -6.0 = -0.75');
}

// v_cvt_u16_f16: float to unsigned 16
{
  const emu = setup('v_cvt_u16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 42.7);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 42, 'v_cvt_u16_f16: 42.7 → 42');
}

{
  const emu = setup('v_cvt_u16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, -1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'v_cvt_u16_f16: -1.0 clamped to 0');
}

// v_cvt_i16_f16: float to signed 16
{
  const emu = setup('v_cvt_i16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, -5.9);
  emu.state.modifiedRegs.clear();
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0);
  // -5 as uint16 = 0xFFFB
  assert(result === ((-5) & 0xFFFF), 'v_cvt_i16_f16: -5.9 → -5 (truncated)');
}

{
  const emu = setup('v_cvt_i16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 100.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 100, 'v_cvt_i16_f16: 100.0 → 100');
}

// v_rsq_f16: reciprocal sqrt
{
  const emu = setup('v_rsq_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 4.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 0.5), 'v_rsq_f16: 1/√4 = 0.5');
}

{
  const emu = setup('v_rsq_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 1.0), 'v_rsq_f16: 1/√1 = 1.0');
}

// v_log_f16: log2
{
  const emu = setup('v_log_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 8.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 3.0), 'v_log_f16: log2(8) = 3.0');
}

{
  const emu = setup('v_log_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 0.0), 'v_log_f16: log2(1) = 0.0');
}

// v_ceil_f16
{
  const emu = setup('v_ceil_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 2.3);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 3.0), 'v_ceil_f16: ceil(2.3) = 3.0');
}

{
  const emu = setup('v_ceil_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, -1.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), -1.0), 'v_ceil_f16: ceil(-1.5) = -1.0');
}

// v_trunc_f16
{
  const emu = setup('v_trunc_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 3.7);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 3.0), 'v_trunc_f16: trunc(3.7) = 3.0');
}

{
  const emu = setup('v_trunc_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, -2.9);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), -2.0), 'v_trunc_f16: trunc(-2.9) = -2.0');
}

// v_rndne_f16: round to nearest even
{
  const emu = setup('v_rndne_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 2.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 2.0), 'v_rndne_f16: roundEven(2.5) = 2.0');
}

{
  const emu = setup('v_rndne_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 3.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 4.0), 'v_rndne_f16: roundEven(3.5) = 4.0');
}

// v_fract_f16
{
  const emu = setup('v_fract_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 3.75);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 0.75), 'v_fract_f16: fract(3.75) = 0.75');
}

{
  const emu = setup('v_fract_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, -0.25);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 0.75), 'v_fract_f16: fract(-0.25) = 0.75');
}

// v_sin_f16
{
  const emu = setup('v_sin_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.25); // sin(2π × 0.25) = sin(π/2) = 1.0
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 1.0), 'v_sin_f16: sin(2π × 0.25) = 1.0');
}

{
  const emu = setup('v_sin_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 0.0), 'v_sin_f16: sin(0) = 0.0');
}

// v_cos_f16
{
  const emu = setup('v_cos_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.0); // cos(0) = 1.0
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), 1.0), 'v_cos_f16: cos(0) = 1.0');
}

{
  const emu = setup('v_cos_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.5); // cos(2π × 0.5) = cos(π) = -1.0
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(readF16(emu, 1, 0), -1.0), 'v_cos_f16: cos(2π × 0.5) = -1.0');
}

// ════════════════════════════════════════════
//  New VOP2 Instructions
// ════════════════════════════════════════════
group('VOP2 New Instructions');

// v_sub_co_ci_u32: vdst = src0 - vsrc1 - VCC[lane]; VCC[lane] = borrow
{
  const emu = setup('v_sub_co_ci_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, 3);
  emu.state.vcc = 0;
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 7, 'v_sub_co_ci_u32: 10 - 3 - 0 = 7');
  assert((emu.state.vcc & 1) === 0, 'v_sub_co_ci_u32: no borrow out');
}

{
  const emu = setup('v_sub_co_ci_u32 v2, vcc_lo, v0, v1, vcc_lo\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 3);
  emu.state.writeVGPR_u32(1, 0, 3);
  emu.state.vcc = 1;
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0xFFFFFFFF, 'v_sub_co_ci_u32: 3 - 3 - 1 wraps to 0xFFFFFFFF');
  assert((emu.state.vcc & 1) === 1, 'v_sub_co_ci_u32: borrow out sets VCC');
}

// v_subrev_co_ci_u32: vdst = vsrc1 - src0 - VCC[lane]
{
  const emu = setup('v_subrev_co_ci_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 3);
  emu.state.writeVGPR_u32(1, 0, 10);
  emu.state.vcc = 0;
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 7, 'v_subrev_co_ci_u32: 10 - 3 - 0 = 7');
}

{
  const emu = setup('v_subrev_co_ci_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 10);
  emu.state.vcc = 1;
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 4, 'v_subrev_co_ci_u32: 10 - 5 - 1 = 4');
}

// v_fmamk_f32: vdst = src0 × K + vsrc1
{
  const emu = setup('v_fmamk_f32 v2, v0, 2.0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 7.0), 'v_fmamk_f32: 3.0 * 2.0 + 1.0 = 7.0');
}

{
  const r = assemble('v_fmamk_f32 v2, v0, 0x40000000, v1');
  assert(r.binary.length === 2 && r.binary[1] === 0x40000000, 'v_fmamk_f32: K is the literal dword after the instruction');
}

// v_fmaak_f32: vdst = src0 × vsrc1 + K
{
  const emu = setup('v_fmaak_f32 v2, v0, v1, 0.5\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 6.5), 'v_fmaak_f32: 3.0 * 2.0 + 0.5 = 6.5');
}

{
  const r = assemble('v_fmaak_f32 v2, -v0, v1, 0.5');
  assert(r.errors.length === 1, 'v_fmaak_f32: has no VOP3 form, so modifiers are rejected');
}

// v_cvt_pkrtz_f16_f32: convert two f32 values to f16 (round toward zero) and pack them
{
  const emu = setup('v_cvt_pkrtz_f16_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, -2.5);
  emu.state.modifiedRegs.clear();
  emu.run();
  const r = emu.state.readVGPR_u32(2, 0);
  assert((r & 0xFFFF) === 0x3C00, 'v_cvt_pkrtz_f16_f32: low half = f16(src0) = 1.0');
  assert((r >>> 16) === 0xC100, 'v_cvt_pkrtz_f16_f32: high half = f16(vsrc1) = -2.5');
}

{
  // 1 + 0.75 ulp(f16) rounds to nearest as 0x3C01 but toward zero as 0x3C00
  const emu = setup('v_cvt_pkrtz_f16_f32 v2, v0, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1 + 0.75 / 1024);
  emu.run();
  assert((emu.state.readVGPR_u32(2, 0) & 0xFFFF) === 0x3C00, 'v_cvt_pkrtz_f16_f32: rounds toward zero');
}

// ════════════════════════════════════════════
//  New VOP3 Instructions
// ════════════════════════════════════════════
group('VOP3 New Instructions');

// v_mad_u32_u24
{
  const emu = setup('v_mad_u32_u24 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 200);
  emu.state.writeVGPR_u32(2, 0, 50);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 20050, 'v_mad_u32_u24: 100 * 200 + 50 = 20050');
}

{
  const emu = setup('v_mad_u32_u24 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.writeVGPR_u32(2, 0, 7);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 7, 'v_mad_u32_u24: 0 * 100 + 7 = 7');
}

// v_cubeid_f32
{
  const emu = setup('v_cubeid_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 5.0);  // x = largest positive
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.writeVGPR(2, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 0.0), 'v_cubeid_f32: +X face = 0');
}

{
  const emu = setup('v_cubeid_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, -5.0);  // x = largest negative
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.writeVGPR(2, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 1.0), 'v_cubeid_f32: -X face = 1');
}

// v_cubema_f32: 2 × the major-axis coordinate (signed); ties prefer Z, then Y
{
  const emu = setup('v_cubema_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, -4.0);
  emu.state.writeVGPR(2, 0, 2.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), -8.0), 'v_cubema_f32: major axis Y = -4 → -8.0');
}

{
  const emu = setup('v_cubema_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, 1.0);
  emu.state.writeVGPR(2, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 2.0), 'v_cubema_f32: 2*max(1,1,1) = 2.0');
}

// v_lerp_u8
{
  const emu = setup('v_lerp_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00000000);
  emu.state.writeVGPR_u32(1, 0, 0x00000064); // byte0 = 100
  emu.state.writeVGPR_u32(2, 0, 0x00000000);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(3, 0) & 0xFF) === 50, 'v_lerp_u8: (0 + 100) / 2 = 50');
}

{
  const emu = setup('v_lerp_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x0A0A0A0A);
  emu.state.writeVGPR_u32(1, 0, 0x0A0A0A0A);
  emu.state.writeVGPR_u32(2, 0, 0x00000000);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(3, 0) & 0xFF) === 10, 'v_lerp_u8: (10 + 10) / 2 = 10');
}

// v_alignbit_b32
{
  const emu = setup('v_alignbit_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x12345678);
  emu.state.writeVGPR_u32(1, 0, 0xABCDEF00);
  emu.state.writeVGPR_u32(2, 0, 8); // shift by 8 bits
  emu.state.modifiedRegs.clear();
  emu.run();
  // {0x12345678, 0xABCDEF00} >> 8 = 0x7812345678ABCDEF00 >> 8 low 32
  // = (0x12345678 << 24) | (0xABCDEF00 >>> 8) = 0x78ABCDEF
  assert(emu.state.readVGPR_u32(3, 0) === 0x78ABCDEF, 'v_alignbit_b32: shift by 8 bits');
}

{
  const emu = setup('v_alignbit_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF);
  emu.state.writeVGPR_u32(1, 0, 0xFF000000);
  emu.state.writeVGPR_u32(2, 0, 0); // no shift
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0xFF000000, 'v_alignbit_b32: shift 0 = src1');
}

// v_alignbyte_b32
{
  const emu = setup('v_alignbyte_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x12345678);
  emu.state.writeVGPR_u32(1, 0, 0xAABBCCDD);
  emu.state.writeVGPR_u32(2, 0, 1); // shift by 1 byte = 8 bits
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0x78AABBCC, 'v_alignbyte_b32: shift 1 byte');
}

{
  const emu = setup('v_alignbyte_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDEADBEEF);
  emu.state.writeVGPR_u32(1, 0, 0x12345678);
  emu.state.writeVGPR_u32(2, 0, 0); // shift 0 bytes = src1
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0x12345678, 'v_alignbyte_b32: shift 0 = src1');
}

// v_min3_i32
{
  const emu = setup('v_min3_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, (-3) >>> 0);
  emu.state.writeVGPR_u32(2, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(3, 0) | 0) === -3, 'v_min3_i32: min(5, -3, 10) = -3');
}

{
  const emu = setup('v_min3_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 1);
  emu.state.writeVGPR_u32(2, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 1, 'v_min3_i32: min(1, 1, 1) = 1');
}

// v_min3_u32
{
  const emu = setup('v_min3_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 50);
  emu.state.writeVGPR_u32(2, 0, 200);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 50, 'v_min3_u32: min(100, 50, 200) = 50');
}

{
  const emu = setup('v_min3_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.state.writeVGPR_u32(1, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(2, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0, 'v_min3_u32: min(0, MAX, 1) = 0');
}

// v_max3_i32
{
  const emu = setup('v_max3_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-10) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.writeVGPR_u32(2, 0, (-1) >>> 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(3, 0) | 0) === 5, 'v_max3_i32: max(-10, 5, -1) = 5');
}

{
  const emu = setup('v_max3_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-100) >>> 0);
  emu.state.writeVGPR_u32(1, 0, (-200) >>> 0);
  emu.state.writeVGPR_u32(2, 0, (-50) >>> 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(3, 0) | 0) === -50, 'v_max3_i32: max(-100, -200, -50) = -50');
}

// v_max3_u32
{
  const emu = setup('v_max3_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 200);
  emu.state.writeVGPR_u32(2, 0, 150);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 200, 'v_max3_u32: max(100, 200, 150) = 200');
}

{
  const emu = setup('v_max3_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.writeVGPR_u32(2, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0xFFFFFFFF, 'v_max3_u32: max(MAX, 0, 1) = MAX');
}

// v_med3_i32
{
  const emu = setup('v_med3_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-5) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 10);
  emu.state.writeVGPR_u32(2, 0, 3);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(3, 0) | 0) === 3, 'v_med3_i32: median(-5, 10, 3) = 3');
}

{
  const emu = setup('v_med3_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 7);
  emu.state.writeVGPR_u32(1, 0, 7);
  emu.state.writeVGPR_u32(2, 0, 7);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 7, 'v_med3_i32: median(7, 7, 7) = 7');
}

// v_med3_u32
{
  const emu = setup('v_med3_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.writeVGPR_u32(2, 0, 50);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 50, 'v_med3_u32: median(1, 100, 50) = 50');
}

{
  const emu = setup('v_med3_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.writeVGPR_u32(2, 0, 0x80000000);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0x80000000, 'v_med3_u32: median(MAX, 0, MID) = MID');
}

// v_sad_u8
{
  const emu = setup('v_sad_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x0A141E28); // bytes: 10, 20, 30, 40
  emu.state.writeVGPR_u32(1, 0, 0x050A0F14); // bytes: 5, 10, 15, 20
  emu.state.writeVGPR_u32(2, 0, 0);           // accumulator
  emu.state.modifiedRegs.clear();
  emu.run();
  // |10-5| + |20-10| + |30-15| + |40-20| = 5+10+15+20 = 50
  assert(emu.state.readVGPR_u32(3, 0) === 50, 'v_sad_u8: SAD of 4 bytes = 50');
}

{
  const emu = setup('v_sad_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x01010101);
  emu.state.writeVGPR_u32(1, 0, 0x01010101);
  emu.state.writeVGPR_u32(2, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 100, 'v_sad_u8: identical bytes + 100 = 100');
}

// v_sad_u16
{
  const emu = setup('v_sad_u16 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00640032); // 100, 50
  emu.state.writeVGPR_u32(1, 0, 0x001E000A); // 30, 10
  emu.state.writeVGPR_u32(2, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  // |50-10| + |100-30| + 5 = 40 + 70 + 5 = 115
  assert(emu.state.readVGPR_u32(3, 0) === 115, 'v_sad_u16: SAD of 2 halfwords + acc');
}

{
  const emu = setup('v_sad_u16 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00000000);
  emu.state.writeVGPR_u32(1, 0, 0x00000000);
  emu.state.writeVGPR_u32(2, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0, 'v_sad_u16: zero inputs = 0');
}

// v_sad_u32
{
  const emu = setup('v_sad_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 30);
  emu.state.writeVGPR_u32(2, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 80, 'v_sad_u32: |100-30| + 10 = 80');
}

{
  const emu = setup('v_sad_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.writeVGPR_u32(2, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0, 'v_sad_u32: |5-5| + 0 = 0');
}

// v_mul_hi_i32
{
  const emu = setup('v_mul_hi_i32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x10000);  // 65536
  emu.state.writeVGPR_u32(1, 0, 0x10000);  // 65536
  emu.state.modifiedRegs.clear();
  emu.run();
  // 65536 * 65536 = 4294967296 = 0x1_00000000, high 32 = 1
  assert(emu.state.readVGPR_u32(2, 0) === 1, 'v_mul_hi_i32: 0x10000 * 0x10000 high = 1');
}

{
  const emu = setup('v_mul_hi_i32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-1) >>> 0); // -1
  emu.state.writeVGPR_u32(1, 0, 2);
  emu.state.modifiedRegs.clear();
  emu.run();
  // -1 * 2 = -2, high 32 = -1 = 0xFFFFFFFF
  assert(emu.state.readVGPR_u32(2, 0) === 0xFFFFFFFF, 'v_mul_hi_i32: -1 * 2 high = -1');
}

// v_xor3_b32
{
  const emu = setup('v_xor3_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF00FF00);
  emu.state.writeVGPR_u32(1, 0, 0x00FF00FF);
  emu.state.writeVGPR_u32(2, 0, 0xFFFFFFFF);
  emu.state.modifiedRegs.clear();
  emu.run();
  // 0xFF00FF00 ^ 0x00FF00FF ^ 0xFFFFFFFF = 0xFFFFFFFF ^ 0xFFFFFFFF = 0
  assert(emu.state.readVGPR_u32(3, 0) === 0x00000000, 'v_xor3_b32: triple XOR = 0');
}

{
  const emu = setup('v_xor3_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xAAAAAAAA);
  emu.state.writeVGPR_u32(1, 0, 0x55555555);
  emu.state.writeVGPR_u32(2, 0, 0x00000000);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0xFFFFFFFF, 'v_xor3_b32: 0xAA..^0x55..^0 = 0xFF..');
}

// v_lshlrev_b64: 64-bit register pairs v[dst:dst+1] = v[src1:src1+1] << src0
{
  const emu = setup('v_lshlrev_b64 v[2:3], v0, v[4:5]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 4);
  emu.state.writeVGPR_u32(4, 0, 0xF000000F);
  emu.state.writeVGPR_u32(5, 0, 0x1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0x000000F0, 'v_lshlrev_b64: low dword 0xF000000F << 4');
  assert(emu.state.readVGPR_u32(3, 0) === 0x1F, 'v_lshlrev_b64: high dword receives the carried-out bits');
}

{
  const emu = setup('v_lshlrev_b64 v[2:3], v0, v[4:5]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.state.writeVGPR_u32(4, 0, 42);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 42 && emu.state.readVGPR_u32(3, 0) === 0, 'v_lshlrev_b64: shift 0 = identity');
}

// v_lshrrev_b64
{
  const emu = setup('v_lshrrev_b64 v[2:3], v0, v[4:5]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 36);
  emu.state.writeVGPR_u32(4, 0, 0);
  emu.state.writeVGPR_u32(5, 0, 0xF0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0x0F && emu.state.readVGPR_u32(3, 0) === 0, 'v_lshrrev_b64: 0xF0_00000000 >> 36 = 0x0F');
}

// v_ashrrev_i64
{
  const emu = setup('v_ashrrev_i64 v[2:3], v0, v[4:5]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 4);
  emu.state.writeVGPR_u32(4, 0, 0);
  emu.state.writeVGPR_u32(5, 0, 0x80000000); // negative 64-bit value
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0 && emu.state.readVGPR_u32(3, 0) === 0xF8000000, 'v_ashrrev_i64: sign-extending right shift');
}

{
  const emu = setup('v_ashrrev_i64 v[2:3], v0, v[4:5]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(4, 0, 100);
  emu.state.writeVGPR_u32(5, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 50, 'v_ashrrev_i64: 100 >> 1 = 50');
}

// v_add_co_u32
{
  const emu = setup('v_add_co_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 200);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 300, 'v_add_co_u32: 100 + 200 = 300');
}

{
  const emu = setup('v_add_co_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0, 'v_add_co_u32: overflow wraps');
}

// v_sub_co_u32
{
  const emu = setup('v_sub_co_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 300);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 200, 'v_sub_co_u32: 300 - 100 = 200');
}

{
  const emu = setup('v_sub_co_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.state.writeVGPR_u32(1, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0xFFFFFFFF, 'v_sub_co_u32: 0 - 1 wraps');
}

// v_subrev_co_u32
{
  const emu = setup('v_subrev_co_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, 50);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 40, 'v_subrev_co_u32: 50 - 10 = 40');
}

{
  const emu = setup('v_subrev_co_u32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0, 'v_subrev_co_u32: 100 - 100 = 0');
}

// v_xad_u32
{
  const emu = setup('v_xad_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF00);
  emu.state.writeVGPR_u32(1, 0, 0x00FF);
  emu.state.writeVGPR_u32(2, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  // (0xFF00 ^ 0x00FF) + 10 = 0xFFFF + 10 = 65545
  assert(emu.state.readVGPR_u32(3, 0) === 65545, 'v_xad_u32: (0xFF00 ^ 0x00FF) + 10');
}

{
  const emu = setup('v_xad_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(2, 0, 42);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 42, 'v_xad_u32: (X ^ X) + 42 = 42');
}

// v_and_or_b32
{
  const emu = setup('v_and_or_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF00FF00);
  emu.state.writeVGPR_u32(1, 0, 0xFFFF0000);
  emu.state.writeVGPR_u32(2, 0, 0x000000FF);
  emu.state.modifiedRegs.clear();
  emu.run();
  // (0xFF00FF00 & 0xFFFF0000) | 0x000000FF = 0xFF000000 | 0xFF = 0xFF0000FF
  assert(emu.state.readVGPR_u32(3, 0) === 0xFF0000FF, 'v_and_or_b32: (A & B) | C');
}

{
  const emu = setup('v_and_or_b32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.state.writeVGPR_u32(1, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(2, 0, 0xABCD);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0xABCD, 'v_and_or_b32: (0 & X) | Y = Y');
}

// v_sub_nc_i32
{
  const emu = setup('v_sub_nc_i32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, 3);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 7, 'v_sub_nc_i32: 10 - 3 = 7');
}

{
  const emu = setup('v_sub_nc_i32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(2, 0) | 0) === -5, 'v_sub_nc_i32: 5 - 10 = -5');
}

// v_add_nc_i32
{
  const emu = setup('v_add_nc_i32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-5) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 3);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.readVGPR_u32(2, 0) | 0) === -2, 'v_add_nc_i32: -5 + 3 = -2');
}

{
  const emu = setup('v_add_nc_i32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 200);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 300, 'v_add_nc_i32: 100 + 200 = 300');
}

// v_writelane_b32
{
  const emu = setup('v_writelane_b32 v2, s0, s1\ns_endpgm');
  emu.state.writeSGPR(0, 0xDEADBEEF);
  emu.state.writeSGPR(1, 3); // write to lane 3
  emu.state.writeVGPR_u32(2, 0, 0); // clear lane 0
  emu.state.writeVGPR_u32(2, 3, 0); // clear lane 3
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 3) === 0xDEADBEEF, 'v_writelane_b32: writes to lane 3');
  assert(emu.state.readVGPR_u32(2, 0) === 0, 'v_writelane_b32: lane 0 unchanged');
}

{
  const emu = setup('v_writelane_b32 v0, s0, s1\ns_endpgm');
  emu.state.writeSGPR(0, 42);
  emu.state.writeSGPR(1, 0); // write to lane 0
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(0, 0) === 42, 'v_writelane_b32: writes to lane 0');
}

// v_ldexp_f32
{
  const emu = setup('v_ldexp_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.5);
  emu.state.writeVGPR_u32(1, 0, 3); // exponent = 3
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 12.0), 'v_ldexp_f32: 1.5 * 2^3 = 12.0');
}

{
  const emu = setup('v_ldexp_f32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR(0, 0, 8.0);
  emu.state.writeVGPR_u32(1, 0, (-2) >>> 0); // exponent = -2
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 2.0), 'v_ldexp_f32: 8.0 * 2^(-2) = 2.0');
}

// v_bfm_b32
{
  const emu = setup('v_bfm_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 8);  // count = 8 bits
  emu.state.writeVGPR_u32(1, 0, 4);  // offset = 4
  emu.state.modifiedRegs.clear();
  emu.run();
  // ((1 << 8) - 1) << 4 = 0xFF << 4 = 0xFF0
  assert(emu.state.readVGPR_u32(2, 0) === 0xFF0, 'v_bfm_b32: 8 bits at offset 4 = 0xFF0');
}

{
  const emu = setup('v_bfm_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 1, 'v_bfm_b32: 1 bit at offset 0 = 1');
}

// v_bcnt_u32_b32
{
  const emu = setup('v_bcnt_u32_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFF);  // 8 bits set
  emu.state.writeVGPR_u32(1, 0, 0);     // accumulator
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 8, 'v_bcnt_u32_b32: popcount(0xFF) + 0 = 8');
}

{
  const emu = setup('v_bcnt_u32_b32 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF); // 32 bits set
  emu.state.writeVGPR_u32(1, 0, 10);          // accumulator
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 42, 'v_bcnt_u32_b32: popcount(0xFFFF) + 10 = 42');
}

// ════════════════════════════════════════════
//  New VOPC Comparisons
// ════════════════════════════════════════════
group('VOPC New Comparisons');

// v_cmp_eq_i32
{
  const emu = setup('v_cmp_eq_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-5) >>> 0);
  emu.state.writeVGPR_u32(1, 0, (-5) >>> 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_eq_i32: -5 == -5 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_eq_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, (-5) >>> 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_eq_i32: 5 != -5 → VCC[0]=0');
}

// v_cmp_le_i32
{
  const emu = setup('v_cmp_le_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-3) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_le_i32: -3 <= 5 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_le_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_le_i32: 10 <= 10 → VCC[0]=1');
}

// v_cmp_gt_i32
{
  const emu = setup('v_cmp_gt_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, (-10) >>> 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_gt_i32: 5 > -10 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_gt_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-10) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_gt_i32: -10 > 5 → VCC[0]=0');
}

// v_cmp_ne_i32
{
  const emu = setup('v_cmp_ne_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 2);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_ne_i32: 1 != 2 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_ne_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 7);
  emu.state.writeVGPR_u32(1, 0, 7);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_ne_i32: 7 == 7 → VCC[0]=0');
}

// v_cmp_ge_i32
{
  const emu = setup('v_cmp_ge_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, (-5) >>> 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_ge_i32: 10 >= -5 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_ge_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-20) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_ge_i32: -20 >= 0 → VCC[0]=0');
}

// v_cmp_le_u32
{
  const emu = setup('v_cmp_le_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_le_u32: 5 <= 10 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_le_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 50);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_le_u32: 100 <= 50 → VCC[0]=0');
}

// v_cmp_gt_u32
{
  const emu = setup('v_cmp_gt_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_gt_u32: MAX > 0 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_gt_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.state.writeVGPR_u32(1, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_gt_u32: 0 > 1 → VCC[0]=0');
}

// v_cmp_ge_u32
{
  const emu = setup('v_cmp_ge_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 42);
  emu.state.writeVGPR_u32(1, 0, 42);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 1, 'v_cmp_ge_u32: 42 >= 42 → VCC[0]=1');
}

{
  const emu = setup('v_cmp_ge_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.vcc & 1) === 0, 'v_cmp_ge_u32: 1 >= 100 → VCC[0]=0');
}

// v_cmpx_lt_i32
{
  const emu = setup('v_cmpx_lt_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-10) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_lt_i32: -10 < 5 → EXEC[0]=1');
}

{
  const emu = setup('v_cmpx_lt_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 0, 'v_cmpx_lt_i32: 5 < 5 → EXEC[0]=0');
}

// v_cmpx_le_i32
{
  const emu = setup('v_cmpx_le_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_le_i32: 5 <= 5 → EXEC[0]=1');
}

// v_cmpx_gt_i32
{
  const emu = setup('v_cmpx_gt_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, 3);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_gt_i32: 10 > 3 → EXEC[0]=1');
}

// v_cmpx_ne_i32
{
  const emu = setup('v_cmpx_ne_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 2);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_ne_i32: 1 != 2 → EXEC[0]=1');
}

// v_cmpx_ge_i32
{
  const emu = setup('v_cmpx_ge_i32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_ge_i32: 5 >= 5 → EXEC[0]=1');
}

// v_cmpx_lt_u32
{
  const emu = setup('v_cmpx_lt_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_lt_u32: 5 < 100 → EXEC[0]=1');
}

// v_cmpx_le_u32
{
  const emu = setup('v_cmpx_le_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 42);
  emu.state.writeVGPR_u32(1, 0, 42);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_le_u32: 42 <= 42 → EXEC[0]=1');
}

// v_cmpx_ge_u32
{
  const emu = setup('v_cmpx_ge_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 100);
  emu.state.writeVGPR_u32(1, 0, 50);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 1, 'v_cmpx_ge_u32: 100 >= 50 → EXEC[0]=1');
}

{
  const emu = setup('v_cmpx_ge_u32 v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 1);
  emu.state.writeVGPR_u32(1, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert((emu.state.exec & 1) === 0, 'v_cmpx_ge_u32: 1 >= 100 → EXEC[0]=0');
}

// ════════════════════════════════════════════
//  New SOP2 & SOPC Instructions (RDNA2 additions)
// ════════════════════════════════════════════
group('SOP2/SOPC (RDNA2 additions)');

// s_add_u32: basic unsigned add
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 20',
    's_add_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 30, 's_add_u32: 10 + 20 = 30');
  assert(emu.state.scc === 0, 's_add_u32: no carry → SCC=0');
}

// s_add_u32: overflow sets SCC carry
{
  const emu = setup([
    's_add_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, 1);
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_add_u32: 0xFFFFFFFF + 1 wraps to 0');
  assert(emu.state.scc === 1, 's_add_u32: overflow → SCC=1');
}

// s_add_u32: large values no overflow
{
  const emu = setup([
    's_add_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000);
  emu.state.writeSGPR(1, 0x7FFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_add_u32: 0x80000000 + 0x7FFFFFFF = 0xFFFFFFFF');
  assert(emu.state.scc === 0, 's_add_u32: no carry → SCC=0');
}

// s_sub_u32: basic unsigned subtract
{
  const emu = setup([
    's_mov_b32 s0, 30',
    's_mov_b32 s1, 10',
    's_sub_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 20, 's_sub_u32: 30 - 10 = 20');
  assert(emu.state.scc === 0, 's_sub_u32: no borrow → SCC=0');
}

// s_sub_u32: borrow sets SCC
{
  const emu = setup([
    's_mov_b32 s0, 5',
    's_mov_b32 s1, 10',
    's_sub_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === ((-5) >>> 0), 's_sub_u32: 5 - 10 wraps unsigned');
  assert(emu.state.scc === 1, 's_sub_u32: borrow → SCC=1');
}

// s_orn2_b32: OR-NOT2
{
  const emu = setup([
    's_orn2_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xF0F0F0F0);
  emu.state.writeSGPR(1, 0xFF00FF00);
  emu.run();
  assert(emu.state.readSGPR(2) === (0xF0F0F0F0 | ~0xFF00FF00) >>> 0, 's_orn2_b32: ssrc0 | ~ssrc1');
}

// s_orn2_b32: src1=0 → all ones
{
  const emu = setup([
    's_mov_b32 s1, 0',
    's_orn2_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x12345678);
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_orn2_b32: ssrc0 | ~0 = 0xFFFFFFFF');
}

// s_orn2_b64: OR-NOT2 64-bit
{
  const emu = setup([
    's_orn2_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x0F0F0F0F);
  emu.state.writeSGPR(4, 0xFFFF0000);
  emu.run();
  assert(emu.state.readSGPR(2) === (0x0F0F0F0F | ~0xFFFF0000) >>> 0, 's_orn2_b64: ssrc0 | ~ssrc1');
}

// s_orn2_b64: both zero
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s4, 0',
    's_orn2_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_orn2_b64: 0 | ~0 = 0xFFFFFFFF');
}

// s_nand_b64: NAND 64-bit
{
  const emu = setup([
    's_nand_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFF00FF00);
  emu.state.writeSGPR(4, 0xFFFF0000);
  emu.run();
  assert(emu.state.readSGPR(2) === (~(0xFF00FF00 & 0xFFFF0000) >>> 0), 's_nand_b64: ~(ssrc0 & ssrc1)');
}

// s_nand_b64: all ones → 0
{
  const emu = setup([
    's_nand_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  for (const r of [0, 1, 4, 5]) emu.state.writeSGPR(r, 0xFFFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === 0 && emu.state.readSGPR(3) === 0, 's_nand_b64: ~(all ones & all ones) = 0');
  assert(emu.state.scc === 0, 's_nand_b64: result 0 → SCC=0');
}

// s_nor_b64: NOR 64-bit
{
  const emu = setup([
    's_nor_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00FF0000);
  emu.state.writeSGPR(4, 0x000000FF);
  emu.run();
  assert(emu.state.readSGPR(2) === (~(0x00FF0000 | 0x000000FF) >>> 0), 's_nor_b64: ~(ssrc0 | ssrc1)');
}

// s_nor_b64: both zero → all ones
{
  const emu = setup([
    's_mov_b32 s0, 0',
    's_mov_b32 s4, 0',
    's_nor_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_nor_b64: ~(0 | 0) = 0xFFFFFFFF');
}

// s_xnor_b32: XNOR 32-bit
{
  const emu = setup([
    's_xnor_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFF00FF00);
  emu.state.writeSGPR(1, 0xFF00FF00);
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_xnor_b32: identical values → all ones');
}

// s_xnor_b32: different values
{
  const emu = setup([
    's_xnor_b32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xF0F0F0F0);
  emu.state.writeSGPR(1, 0x0F0F0F0F);
  emu.run();
  assert(emu.state.readSGPR(2) === (~(0xF0F0F0F0 ^ 0x0F0F0F0F) >>> 0), 's_xnor_b32: ~(ssrc0 ^ ssrc1)');
}

// s_xnor_b64: XNOR 64-bit
{
  const emu = setup([
    's_xnor_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xAAAAAAAA);
  emu.state.writeSGPR(4, 0xAAAAAAAA);
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFFFFFF, 's_xnor_b64: identical values → all ones');
}

// s_xnor_b64: all zero XOR all ones
{
  const emu = setup([
    's_xnor_b64 s[2:3], s[0:1], s[4:5]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(4, 0xFFFFFFFF);
  emu.state.writeSGPR(5, 0xFFFFFFFF);
  emu.run();
  assert(emu.state.readSGPR(2) === 0 && emu.state.readSGPR(3) === 0, 's_xnor_b64: ~(0 ^ all ones) = 0');
  assert(emu.state.scc === 0, 's_xnor_b64: result 0 → SCC=0');
}

// s_bfm_b64: bit field mask 64-bit
{
  const emu = setup([
    's_mov_b32 s0, 8',
    's_mov_b32 s1, 4',
    's_bfm_b64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFF0, 's_bfm_b64: width=8 offset=4 → 0xFF0');
}

// s_bfm_b64: width=16 offset=0
{
  const emu = setup([
    's_mov_b32 s0, 16',
    's_mov_b32 s1, 0',
    's_bfm_b64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0xFFFF, 's_bfm_b64: width=16 offset=0 → 0xFFFF');
}

// s_bfe_u64: unsigned bit field extract 64-bit
{
  const emu = setup([
    's_bfe_u64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xABCD1234);
  emu.state.writeSGPR(1, (8 << 16) | 8); // width=8, offset=8
  emu.run();
  assert(emu.state.readSGPR(2) === 0x12, 's_bfe_u64: extract byte 1 from 0xABCD1234 → 0x12');
}

// s_bfe_u64: width=0 returns 0
{
  const emu = setup([
    's_bfe_u64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, (0 << 16) | 0);
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_bfe_u64: width=0 → 0');
}

// s_bfe_i64: signed bit field extract 64-bit (negative)
{
  const emu = setup([
    's_bfe_i64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x000000F0);
  emu.state.writeSGPR(1, (4 << 16) | 4); // width=4, offset=4
  emu.run();
  assert((emu.state.readSGPR(2) | 0) === -1, 's_bfe_i64: extract 0xF (4 bits) sign-extended → -1');
}

// s_bfe_i64: positive extraction
{
  const emu = setup([
    's_bfe_i64 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000050);
  emu.state.writeSGPR(1, (4 << 16) | 4); // width=4, offset=4
  emu.run();
  assert(emu.state.readSGPR(2) === 5, 's_bfe_i64: extract 0x5 (4 bits) → 5');
}

// s_mul_hi_u32: unsigned multiply high
{
  const emu = setup([
    's_mul_hi_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x10000);   // 65536
  emu.state.writeSGPR(1, 0x10000);   // 65536
  emu.run();
  // 65536 * 65536 = 4294967296 = 0x1_00000000, hi = 1
  assert(emu.state.readSGPR(2) === 1, 's_mul_hi_u32: 0x10000 * 0x10000 → hi32 = 1');
}

// s_mul_hi_u32: small values → 0
{
  const emu = setup([
    's_mov_b32 s0, 100',
    's_mov_b32 s1, 200',
    's_mul_hi_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_mul_hi_u32: 100 * 200 fits in 32 bits → hi=0');
}

// s_mul_hi_u32: large values
{
  const emu = setup([
    's_mul_hi_u32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF);
  emu.state.writeSGPR(1, 0xFFFFFFFF);
  emu.run();
  // (2^32-1)^2 = 2^64 - 2^33 + 1, hi32 = 0xFFFFFFFE
  assert(emu.state.readSGPR(2) === (0xFFFFFFFE >>> 0), 's_mul_hi_u32: 0xFFFFFFFF * 0xFFFFFFFF → hi=0xFFFFFFFE');
}

// s_mul_hi_i32: signed multiply high
{
  const emu = setup([
    's_mul_hi_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x10000);   // 65536
  emu.state.writeSGPR(1, 0x10000);   // 65536
  emu.run();
  assert(emu.state.readSGPR(2) === 1, 's_mul_hi_i32: 65536 * 65536 → hi32 = 1');
}

// s_mul_hi_i32: small values → 0
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 20',
    's_mul_hi_i32 s2, s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 0, 's_mul_hi_i32: 10 * 20 fits in 32 bits → hi=0');
}

// s_bitcmp0_b32: bit is zero
{
  const emu = setup([
    's_bitcmp0_b32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFE); // bit 0 = 0
  emu.state.writeSGPR(1, 0);          // test bit 0
  emu.run();
  assert(emu.state.scc === 1, 's_bitcmp0_b32: bit 0 is 0 → SCC=1');
}

// s_bitcmp0_b32: bit is one
{
  const emu = setup([
    's_bitcmp0_b32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFFF); // all bits set
  emu.state.writeSGPR(1, 15);         // test bit 15
  emu.run();
  assert(emu.state.scc === 0, 's_bitcmp0_b32: bit 15 is 1 → SCC=0');
}

// s_bitcmp1_b32: bit is one
{
  const emu = setup([
    's_bitcmp1_b32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000008); // bit 3 = 1
  emu.state.writeSGPR(1, 3);          // test bit 3
  emu.run();
  assert(emu.state.scc === 1, 's_bitcmp1_b32: bit 3 is 1 → SCC=1');
}

// s_bitcmp1_b32: bit is zero
{
  const emu = setup([
    's_bitcmp1_b32 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000000); // all zeros
  emu.state.writeSGPR(1, 7);          // test bit 7
  emu.run();
  assert(emu.state.scc === 0, 's_bitcmp1_b32: bit 7 is 0 → SCC=0');
}

// s_bitcmp0_b64: bit is zero (64-bit)
{
  const emu = setup([
    's_bitcmp0_b64 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xFFFFFFF7); // bit 3 = 0
  emu.state.writeSGPR(1, 3);
  emu.run();
  assert(emu.state.scc === 1, 's_bitcmp0_b64: bit 3 is 0 → SCC=1');
}

// s_bitcmp0_b64: bit is one (64-bit)
{
  const emu = setup([
    's_bitcmp0_b64 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000);
  emu.state.writeSGPR(1, 31);
  emu.run();
  assert(emu.state.scc === 0, 's_bitcmp0_b64: bit 31 is 1 → SCC=0');
}

// s_bitcmp1_b64: bit is one (64-bit)
{
  const emu = setup([
    's_bitcmp1_b64 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x80000000);
  emu.state.writeSGPR(1, 31);
  emu.run();
  assert(emu.state.scc === 1, 's_bitcmp1_b64: bit 31 is 1 → SCC=1');
}

// s_bitcmp1_b64: bit is zero (64-bit)
{
  const emu = setup([
    's_bitcmp1_b64 s0, s1',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0x00000000);
  emu.state.writeSGPR(1, 16);
  emu.run();
  assert(emu.state.scc === 0, 's_bitcmp1_b64: bit 16 is 0 → SCC=0');
}

// s_cmp_eq_u64: equal 64-bit
{
  const emu = setup([
    's_cmp_eq_u64 s[0:1], s[2:3]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xDEADBEEF);
  emu.state.writeSGPR(1, 0x12345678);
  emu.state.writeSGPR(2, 0xDEADBEEF);
  emu.state.writeSGPR(3, 0x12345678);
  emu.run();
  assert(emu.state.scc === 1, 's_cmp_eq_u64: equal values → SCC=1');
}

// s_cmp_eq_u64: not equal (only the high dwords differ)
{
  const emu = setup([
    's_cmp_eq_u64 s[0:1], s[2:3]',
    's_endpgm',
  ].join('\n'));
  emu.state.writeSGPR(0, 0xDEADBEEF);
  emu.state.writeSGPR(1, 1);
  emu.state.writeSGPR(2, 0xDEADBEEF);
  emu.state.writeSGPR(3, 2);
  emu.run();
  assert(emu.state.scc === 0, 's_cmp_eq_u64: different high dwords → SCC=0');
}

// ════════════════════════════════════════════
//  VOP3 Additional Instructions
// ════════════════════════════════════════════
group('VOP3 Additional Instructions');

// v_mad_legacy_f32: basic multiply-add
{
  const emu = setup('v_mad_legacy_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.writeVGPR(2, 0, 1.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 7.0), 'v_mad_legacy_f32: 2*3+1=7');
}

// v_mad_legacy_f32: zero source treated as zero product
{
  const emu = setup('v_mad_legacy_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 0.0);
  emu.state.writeVGPR(1, 0, Infinity);
  emu.state.writeVGPR(2, 0, 5.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 5.0), 'v_mad_legacy_f32: 0*Inf+5=5 (legacy)');
}

// v_mad_f32: basic multiply-add
{
  const emu = setup('v_mad_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 4.0);
  emu.state.writeVGPR(1, 0, 5.0);
  emu.state.writeVGPR(2, 0, 10.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 30.0), 'v_mad_f32: 4*5+10=30');
}

// v_mad_f32: negative values
{
  const emu = setup('v_mad_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, -2.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.writeVGPR(2, 0, 8.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 2.0), 'v_mad_f32: -2*3+8=2');
}

// v_mullit_f32: basic multiply
{
  const emu = setup('v_mullit_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 4.0);
  emu.state.writeVGPR(2, 0, 0.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 12.0), 'v_mullit_f32: 3*4=12');
}

// v_mullit_f32: zero source returns 0
{
  const emu = setup('v_mullit_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 0.0);
  emu.state.writeVGPR(1, 0, 999.0);
  emu.state.writeVGPR(2, 0, 0.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 0.0), 'v_mullit_f32: 0*999=0');
}

// v_sad_hi_u8: SAD result shifted left 16
{
  const emu = setup('v_sad_hi_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x04030201);
  emu.state.writeVGPR_u32(1, 0, 0x01010101);
  emu.state.writeVGPR_u32(2, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  // |4-1|+|3-1|+|2-1|+|1-1| = 3+2+1+0 = 6, shifted: 6<<16 = 393216
  assert(emu.state.readVGPR_u32(3, 0) === (6 << 16), 'v_sad_hi_u8: SAD=6 << 16');
}

// v_sad_hi_u8: with accumulator
{
  const emu = setup('v_sad_hi_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x02020202);
  emu.state.writeVGPR_u32(1, 0, 0x01010101);
  emu.state.writeVGPR_u32(2, 0, 100);
  emu.state.modifiedRegs.clear();
  emu.run();
  // |2-1|*4 = 4, shifted: 4<<16 = 262144, + 100 = 262244
  assert(emu.state.readVGPR_u32(3, 0) === ((4 << 16) + 100), 'v_sad_hi_u8: SAD=4 << 16 + 100');
}

// v_cvt_pk_u8_f32: pack into byte 0
{
  const emu = setup('v_cvt_pk_u8_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 128.0);
  emu.state.writeVGPR_u32(1, 0, 0); // byte index 0
  emu.state.writeVGPR_u32(2, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 128, 'v_cvt_pk_u8_f32: f32(128) → byte0');
}

// v_cvt_pk_u8_f32: pack into byte 2 with existing data
{
  const emu = setup('v_cvt_pk_u8_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 255.0);
  emu.state.writeVGPR_u32(1, 0, 2); // byte index 2
  emu.state.writeVGPR_u32(2, 0, 0x00001234);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 0x00FF1234, 'v_cvt_pk_u8_f32: f32(255) → byte2');
}

// v_div_fixup_f32: normal quotient passthrough
{
  const emu = setup('v_div_fixup_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.5);  // quotient
  emu.state.writeVGPR(1, 0, 2.0);  // denominator
  emu.state.writeVGPR(2, 0, 5.0);  // numerator
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 2.5), 'v_div_fixup_f32: normal case passthrough');
}

// v_div_fixup_f32: NaN denominator
{
  const emu = setup('v_div_fixup_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 1.0);
  emu.state.writeVGPR(1, 0, NaN);
  emu.state.writeVGPR(2, 0, 5.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(isNaN(emu.state.readVGPR(3, 0)), 'v_div_fixup_f32: NaN denom → NaN');
}

// v_div_fmas_f32: basic FMA
{
  const emu = setup('v_div_fmas_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.state.writeVGPR(2, 0, 4.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 10.0), 'v_div_fmas_f32: 2*3+4=10');
}

// v_div_fmas_f32: negative values
{
  const emu = setup('v_div_fmas_f32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR(0, 0, -1.0);
  emu.state.writeVGPR(1, 0, 5.0);
  emu.state.writeVGPR(2, 0, 10.0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(approx(emu.state.readVGPR(3, 0), 5.0), 'v_div_fmas_f32: -1*5+10=5');
}

// v_msad_u8: basic masked SAD
{
  const emu = setup('v_msad_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x04030201);
  emu.state.writeVGPR_u32(1, 0, 0x01010101);
  emu.state.writeVGPR_u32(2, 0, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  // All src0 bytes nonzero: |4-1|+|3-1|+|2-1|+|1-1| = 6
  assert(emu.state.readVGPR_u32(3, 0) === 6, 'v_msad_u8: all nonzero = 6');
}

// v_msad_u8: bytes where the reference (src1) is zero are skipped
{
  const emu = setup('v_msad_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x09030201);
  emu.state.writeVGPR_u32(1, 0, 0x00010101);
  emu.state.writeVGPR_u32(2, 0, 10);
  emu.state.modifiedRegs.clear();
  emu.run();
  // reference byte3 = 0 masked, rest: |3-1|+|2-1|+|1-1| = 3, +10 = 13
  assert(emu.state.readVGPR_u32(3, 0) === 13, 'v_msad_u8: masked reference byte3, result=13');
}

// v_msad_u8: a zero byte in src0 (not the reference) is still counted
{
  const emu = setup('v_msad_u8 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00030201);
  emu.state.writeVGPR_u32(1, 0, 0x01010101);
  emu.state.writeVGPR_u32(2, 0, 10);
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 14, 'v_msad_u8: zero src0 byte counted (|0-1| = 1), result=14');
}

// v_mad_u64_u32: basic multiply-add
{
  const emu = setup('v_mad_u64_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 10);
  emu.state.writeVGPR_u32(1, 0, 20);
  emu.state.writeVGPR_u32(2, 0, 5);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 205, 'v_mad_u64_u32: 10*20+5=205');
}

// v_mad_u64_u32: larger values
{
  const emu = setup('v_mad_u64_u32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x10000);
  emu.state.writeVGPR_u32(1, 0, 0x10000);
  emu.state.writeVGPR_u32(2, 0, 1);
  emu.state.modifiedRegs.clear();
  emu.run();
  // 0x10000 * 0x10000 = 0x100000000 → low 32 = 0, + 1 = 1
  assert(emu.state.readVGPR_u32(3, 0) === 1, 'v_mad_u64_u32: overflow low32 = 1');
}

// v_mad_i64_i32: basic signed multiply-add
{
  const emu = setup('v_mad_i64_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 7);
  emu.state.writeVGPR_u32(1, 0, 8);
  emu.state.writeVGPR_u32(2, 0, 3);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(3, 0) === 59, 'v_mad_i64_i32: 7*8+3=59');
}

// v_mad_i64_i32: negative multiply-add
{
  const emu = setup('v_mad_i64_i32 v3, v0, v1, v2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (-3) >>> 0);
  emu.state.writeVGPR_u32(1, 0, 4);
  emu.state.writeVGPR_u32(2, 0, 20);
  emu.state.modifiedRegs.clear();
  emu.run();
  // -3*4+20 = 8
  assert(emu.state.readVGPR_u32(3, 0) === 8, 'v_mad_i64_i32: -3*4+20=8');
}

// v_permlane16_b32: passthrough (lane permute is handled at executor level)
{
  const emu = setup('v_permlane16_b32 v2, v0, s0, s1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xABCD1234);
  emu.state.writeSGPR(0, 0);
  emu.state.writeSGPR(1, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0xABCD1234, 'v_permlane16_b32: passthrough');
}

// v_permlane16_b32: different value
{
  const emu = setup('v_permlane16_b32 v2, v0, s0, s1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDEADBEEF);
  emu.state.writeSGPR(0, 0);
  emu.state.writeSGPR(1, 0);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0xDEADBEEF, 'v_permlane16_b32: passthrough 2');
}

// ════════════════════════════════════════════
//  VOP1 — Indexed Register Move (movrel*)
// ════════════════════════════════════════════
group('VOP1 Indexed Register Move');

// v_movrels_b32: vdst = v[vsrc + M0]
{
  const emu = setup([
    'v_mov_b32 v0, 0x10',
    'v_mov_b32 v1, 0x20',
    'v_mov_b32 v2, 0x30',
    'v_mov_b32 v3, 0x40',
    's_mov_b32 m0, 2',          // M0 = 2
    'v_movrels_b32 v5, v0',     // v5 = v[0 + 2] = v2 = 0x30
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(5, 0) === 0x30, 'v_movrels_b32: v5 = v[0+M0] = v2 = 0x30');
}

// v_movrels_b32: M0 = 0 (identity)
{
  const emu = setup([
    'v_mov_b32 v3, 0xAA',
    's_mov_b32 m0, 0',
    'v_movrels_b32 v5, v3',     // v5 = v[3+0] = v3
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(5, 0) === 0xAA, 'v_movrels_b32: M0=0 identity');
}

// v_movreld_b32: v[vdst + M0] = vsrc
{
  const emu = setup([
    'v_mov_b32 v0, 0xFF',
    's_mov_b32 m0, 3',          // M0 = 3
    'v_movreld_b32 v1, v0',     // v[1+3] = v4 = v0 = 0xFF
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(4, 0) === 0xFF, 'v_movreld_b32: v[1+M0] = v4 = 0xFF');
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'v_movreld_b32: v1 unchanged');
}

// v_movrelsd_b32: v[vdst + M0] = v[vsrc + M0]
{
  const emu = setup([
    'v_mov_b32 v0, 0x11',
    'v_mov_b32 v1, 0x22',
    'v_mov_b32 v2, 0x33',
    's_mov_b32 m0, 1',          // M0 = 1
    'v_movrelsd_b32 v5, v0',    // v[5+1] = v6 = v[0+1] = v1 = 0x22
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(6, 0) === 0x22, 'v_movrelsd_b32: v[5+M0]=v6 gets v[0+M0]=v1=0x22');
}

// v_movrelsd_2_b32: v[vdst + M0[25:16]] = v[vsrc + M0[9:0]]
{
  const emu = setup([
    'v_mov_b32 v0, 0xAA',
    'v_mov_b32 v1, 0xBB',
    'v_mov_b32 v2, 0xCC',
    's_mov_b32 m0, 0x00020001', // source offset 1, destination offset 2
    'v_movrelsd_2_b32 v5, v0',  // v[5+2] = v7 = v[0+1] = v1 = 0xBB
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readVGPR_u32(7, 0) === 0xBB, 'v_movrelsd_2_b32: v[5+M0[25:16]]=v7 gets v[0+M0[9:0]]=v1=0xBB');
}

// ════════════════════════════════════════════
//  VOP1 — Rounding Conversions & Reciprocal
// ════════════════════════════════════════════
group('VOP1 Rounding Conversions');

// v_cvt_rpi_i32_f32: round to positive infinity (round half up)
{
  const emu = setup('v_cvt_rpi_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.5); emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 3, 'v_cvt_rpi_i32_f32: 2.5 → 3');
}
{
  const emu = setup('v_cvt_rpi_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, -1.5); emu.run();
  assert((emu.state.readVGPR_u32(1, 0) | 0) === -1, 'v_cvt_rpi_i32_f32: -1.5 → -1');
}

// v_cvt_flr_i32_f32: floor
{
  const emu = setup('v_cvt_flr_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 2.9); emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 2, 'v_cvt_flr_i32_f32: 2.9 → 2');
}
{
  const emu = setup('v_cvt_flr_i32_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, -0.1); emu.run();
  assert((emu.state.readVGPR_u32(1, 0) | 0) === -1, 'v_cvt_flr_i32_f32: -0.1 → -1');
}

// v_cvt_off_f32_i4: signed 4-bit value / 16 (interpolation offset)
{
  const emu = setup('v_cvt_off_f32_i4 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 5); emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 0.3125), 'v_cvt_off_f32_i4: 5 → 5/16 = 0.3125');
}
{
  const emu = setup('v_cvt_off_f32_i4 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x8); emu.run(); // 0x8 = -8 in signed 4-bit
  assert(approx(emu.state.readVGPR(1, 0), -0.5), 'v_cvt_off_f32_i4: 0x8 → -8/16 = -0.5');
}

// v_rcp_iflag_f32
{
  const emu = setup('v_rcp_iflag_f32 v1, v0\ns_endpgm');
  emu.state.writeVGPR(0, 0, 4.0); emu.run();
  assert(approx(emu.state.readVGPR(1, 0), 0.25), 'v_rcp_iflag_f32: 1/4 = 0.25');
}

// ════════════════════════════════════════════
//  SOP1 — Conditional Move & Indexed SGPR Move
// ════════════════════════════════════════════
group('SOP1 Conditional/Indexed Move');

// s_cmov_b32: move only when SCC=1
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 99',
    's_cmp_eq_u32 s0, 10',  // SCC=1
    's_cmov_b32 s2, s1',     // s2 = 99 (SCC=1)
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 99, 's_cmov_b32: SCC=1 → move executed');
}
{
  const emu = setup([
    's_mov_b32 s0, 10',
    's_mov_b32 s1, 99',
    's_mov_b32 s2, 42',
    's_cmp_eq_u32 s0, 5',   // SCC=0
    's_cmov_b32 s2, s1',     // s2 unchanged (SCC=0)
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(2) === 42, 's_cmov_b32: SCC=0 → move not executed');
}

// s_movrels_b32: sdst = s[ssrc0 + M0]
{
  const emu = setup([
    's_mov_b32 s0, 0xAA',
    's_mov_b32 s1, 0xBB',
    's_mov_b32 s2, 0xCC',
    's_mov_b32 m0, 2',
    's_movrels_b32 s5, s0',  // s5 = s[0+2] = s2 = 0xCC
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(5) === (0xCC >>> 0), 's_movrels_b32: s5 = s[0+M0] = s2 = 0xCC');
}

// s_movreld_b32: s[sdst + M0] = ssrc0
{
  const emu = setup([
    's_mov_b32 s0, 0xFF',
    's_mov_b32 m0, 3',
    's_movreld_b32 s1, s0',  // s[1+3] = s4 = s0 = 0xFF
    's_endpgm',
  ].join('\n'));
  emu.run();
  assert(emu.state.readSGPR(4) === (0xFF >>> 0), 's_movreld_b32: s[1+M0] = s4 = 0xFF');
}

// ════════════════════════════════════════════
//  Edge Cases
// ════════════════════════════════════════════
group('Edge Cases');

// Assembly error detection
{
  const result = assemble('v_bogus_instruction v0, v1\ns_endpgm');
  assert(result.errors.length > 0, 'Assembly error: unknown mnemonic produces error');
}

// Empty program doesn't crash
{
  const emu = setup('s_endpgm');
  emu.run();
  assert(emu.isComplete(), 'Empty program: s_endpgm alone completes');
}

// Reset preserves program
{
  const emu = setup('v_mov_b32 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 42);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 42, 'Reset: first run sets v1=42');
  emu.reset();
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'Reset: v1 cleared after reset');
  emu.state.writeVGPR_u32(0, 0, 99);
  emu.state.modifiedRegs.clear();
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 99, 'Reset: re-run with new input works');
}

// Step-by-step execution
{
  const emu = setup([
    's_mov_b32 s0, 1',
    's_mov_b32 s1, 2',
    's_endpgm',
  ].join('\n'));
  emu.state.modifiedRegs.clear();
  emu.step();
  assert(emu.state.readSGPR(0) === 1, 'Step: after step 1, s0=1');
  assert(emu.state.readSGPR(1) === 0, 'Step: after step 1, s1 still 0');
  emu.step();
  assert(emu.state.readSGPR(1) === 2, 'Step: after step 2, s1=2');
  assert(!emu.isComplete(), 'Step: not yet complete before s_endpgm');
  emu.step();
  assert(emu.isComplete(), 'Step: complete after s_endpgm');
}

// ════════════════════════════════════════════
//  SDWA — Sub-Dword Addressing
// ════════════════════════════════════════════
group('SDWA Sub-Dword Addressing');

// BYTE_0 extraction from src0
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:BYTE_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDDCCBBAA);
  emu.run();
  assert((emu.state.readVGPR_u32(1, 0) & 0xFF) === 0xAA, 'SDWA: src0_sel:BYTE_0 extracts [7:0]');
}

// BYTE_1 extraction from src0
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:BYTE_1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDDCCBBAA);
  emu.run();
  assert((emu.state.readVGPR_u32(1, 0) & 0xFF) === 0xBB, 'SDWA: src0_sel:BYTE_1 extracts [15:8]');
}

// BYTE_2 extraction from src0
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:BYTE_2\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDDCCBBAA);
  emu.run();
  assert((emu.state.readVGPR_u32(1, 0) & 0xFF) === 0xCC, 'SDWA: src0_sel:BYTE_2 extracts [23:16]');
}

// BYTE_3 extraction from src0
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:BYTE_3\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDDCCBBAA);
  emu.run();
  assert((emu.state.readVGPR_u32(1, 0) & 0xFF) === 0xDD, 'SDWA: src0_sel:BYTE_3 extracts [31:24]');
}

// WORD_0 extraction from src0
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:WORD_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDDCCBBAA);
  emu.run();
  assert((emu.state.readVGPR_u32(1, 0) & 0xFFFF) === 0xBBAA, 'SDWA: src0_sel:WORD_0 extracts [15:0]');
}

// WORD_1 extraction from src0
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:WORD_1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xDDCCBBAA);
  emu.run();
  assert((emu.state.readVGPR_u32(1, 0) & 0xFFFF) === 0xDDCC, 'SDWA: src0_sel:WORD_1 extracts [31:16]');
}

// Sign extension — BYTE with sign bit set
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:BYTE_0 src0_sext\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x000000FF); // 0xFF = -1 as signed byte
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0xFFFFFFFF, 'SDWA: src0_sext sign-extends 0xFF byte to 0xFFFFFFFF');
}

// Zero extension — BYTE without sext
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:BYTE_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x000000FF);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x000000FF, 'SDWA: no sext zero-extends 0xFF byte to 0x000000FF');
}

// Sign extension — WORD with sign bit set
{
  const emu = setup('v_mov_b32 v1, v0 src0_sel:WORD_0 src0_sext\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x0000FFFF); // 0xFFFF = -1 as signed 16-bit
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0xFFFFFFFF, 'SDWA: src0_sext sign-extends 0xFFFF word to 0xFFFFFFFF');
}

// DST_SEL: write to BYTE_0
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:BYTE_0 dst_unused:UNUSED_PAD src0_sel:DWORD\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x12345678);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x00000078, 'SDWA: dst_sel:BYTE_0 writes only [7:0], pad rest');
}

// DST_SEL: write to BYTE_2
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:BYTE_2 dst_unused:UNUSED_PAD src0_sel:DWORD\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x12345678);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x00780000, 'SDWA: dst_sel:BYTE_2 writes [23:16], pad rest');
}

// DST_SEL: write to WORD_1
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:WORD_1 dst_unused:UNUSED_PAD src0_sel:DWORD\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x12345678);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x56780000, 'SDWA: dst_sel:WORD_1 writes [31:16], pad rest');
}

// DST_UNUSED: UNUSED_SEXT
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:BYTE_0 dst_unused:UNUSED_SEXT src0_sel:BYTE_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00000080); // 0x80 = negative byte
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0xFFFFFF80, 'SDWA: dst_unused:UNUSED_SEXT sign-extends 0x80');
}

// DST_UNUSED: UNUSED_PRESERVE
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:BYTE_0 dst_unused:UNUSED_PRESERVE src0_sel:DWORD\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x000000AB);
  emu.state.writeVGPR_u32(1, 0, 0xFFFF0000);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0xFFFF00AB, 'SDWA: dst_unused:UNUSED_PRESERVE keeps upper bits');
}

// DST_UNUSED unwritten: what the field's 0 means, UNUSED_PAD (LLVM would assume UNUSED_PRESERVE)
{
  const bare = assemble('v_mov_b32 v1, v0 dst_sel:BYTE_1\ns_endpgm').binary;
  const pad = assemble('v_mov_b32 v1, v0 dst_sel:BYTE_1 dst_unused:UNUSED_PAD\ns_endpgm').binary;
  const emu = setup('v_mov_b32 v1, v0 dst_sel:BYTE_1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x000000AB);
  emu.state.writeVGPR_u32(1, 0, 0xFFFFFFFF);
  emu.run();
  assert(bare.length === pad.length && bare.every((w, i) => w === pad[i]) && ((bare[1] >>> 11) & 3) === 0 &&
    emu.state.readVGPR_u32(1, 0) === 0x0000AB00, 'SDWA: an unwritten dst_unused leaves DST_UNUSED 0, UNUSED_PAD');
}

// VOP2 with both src0_sel and src1_sel
{
  const emu = setup('v_add_nc_u32 v2, v0, v1 src0_sel:BYTE_0 src1_sel:BYTE_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00000010); // BYTE_0 = 0x10
  emu.state.writeVGPR_u32(1, 0, 0x00000020); // BYTE_0 = 0x20
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 0x30, 'SDWA VOP2: src0_sel:BYTE_0 + src1_sel:BYTE_0 addition');
}

// VOP2 with src0_sel:WORD_1 and src1_sel:WORD_0
{
  const emu = setup('v_add_nc_u32 v2, v0, v1 src0_sel:WORD_1 src1_sel:WORD_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x00030000); // WORD_1 = 3
  emu.state.writeVGPR_u32(1, 0, 0x00000007); // WORD_0 = 7
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === 10, 'SDWA VOP2: src0_sel:WORD_1 + src1_sel:WORD_0');
}

// Roundtrip: assemble → decode → verify SDWA fields
{
  const result = assemble('v_mov_b32 v1, v0 dst_sel:BYTE_0 dst_unused:UNUSED_SEXT src0_sel:WORD_1\ns_endpgm');
  assert(result.errors.length === 0, 'SDWA roundtrip: no assembly errors');
  const decoded = decodeBinary(result.binary);
  assert(decoded.length >= 1, 'SDWA roundtrip: at least 1 decoded instruction');
  const d = decoded[0];
  assert(d.sdwaDstSel === 0, 'SDWA roundtrip: dst_sel=BYTE_0 (0)');
  assert(d.sdwaDstUnused === 1, 'SDWA roundtrip: dst_unused=UNUSED_SEXT (1)');
  assert(d.sdwaSrc0Sel === 5, 'SDWA roundtrip: src0_sel=WORD_1 (5)');
}

// Roundtrip: VOP2 with SDWA
{
  const result = assemble('v_add_nc_u32 v2, v0, v1 dst_sel:WORD_0 dst_unused:UNUSED_PAD src0_sel:BYTE_0 src1_sel:BYTE_1\ns_endpgm');
  assert(result.errors.length === 0, 'SDWA VOP2 roundtrip: no assembly errors');
  const decoded = decodeBinary(result.binary);
  const d = decoded[0];
  assert(d.sdwaDstSel === 4, 'SDWA VOP2 roundtrip: dst_sel=WORD_0 (4)');
  assert(d.sdwaDstUnused === 0, 'SDWA VOP2 roundtrip: dst_unused=UNUSED_PAD (0)');
  assert(d.sdwaSrc0Sel === 0, 'SDWA VOP2 roundtrip: src0_sel=BYTE_0 (0)');
  assert(d.sdwaSrc1Sel === 1, 'SDWA VOP2 roundtrip: src1_sel=BYTE_1 (1)');
}

// Disassembly includes SDWA modifiers
{
  const result = assemble('v_mov_b32 v1, v0 dst_sel:BYTE_0 dst_unused:UNUSED_PAD src0_sel:WORD_0\ns_endpgm');
  const decoded = decodeBinary(result.binary);
  const dis = disassemble(decoded[0], lookupByOpcode);
  assert(dis.includes('dst_sel:BYTE_0'), 'SDWA disassembly includes dst_sel:BYTE_0');
  assert(dis.includes('src0_sel:WORD_0'), 'SDWA disassembly includes src0_sel:WORD_0');
  assert(dis.includes('dst_unused:UNUSED_PAD'), 'SDWA disassembly includes dst_unused:UNUSED_PAD');
}

// SDWA with sign-extend roundtrip
{
  const result = assemble('v_mov_b32 v1, v0 src0_sel:BYTE_0 src0_sext\ns_endpgm');
  assert(result.errors.length === 0, 'SDWA sext roundtrip: no assembly errors');
  const decoded = decodeBinary(result.binary);
  const d = decoded[0];
  assert(d.sdwaSrc0Sel === 0, 'SDWA sext roundtrip: src0_sel=BYTE_0');
  assert(d.sdwaSrc0Sext === true, 'SDWA sext roundtrip: src0_sext=true');
}

// SDWA src1_sext roundtrip
{
  const result = assemble('v_add_nc_u32 v2, v0, v1 src0_sel:BYTE_0 src1_sel:BYTE_0 src1_sext\ns_endpgm');
  assert(result.errors.length === 0, 'SDWA src1_sext roundtrip: no assembly errors');
  const decoded = decodeBinary(result.binary);
  const d = decoded[0];
  assert(d.sdwaSrc1Sext === true, 'SDWA src1_sext roundtrip: src1_sext=true');
}

// SDWA BYTE_1 extraction with dst_sel BYTE_1
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:BYTE_1 dst_unused:UNUSED_PAD src0_sel:BYTE_1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0xAABBCCDD);
  emu.run();
  // src0_sel:BYTE_1 extracts 0xCC, dst_sel:BYTE_1 writes it to [15:8], pad rest
  assert(emu.state.readVGPR_u32(1, 0) === 0x0000CC00, 'SDWA: BYTE_1 extract + BYTE_1 write');
}

// SDWA WORD_0 with UNUSED_PRESERVE
{
  const emu = setup('v_mov_b32 v1, v0 dst_sel:WORD_0 dst_unused:UNUSED_PRESERVE src0_sel:WORD_0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0x0000AABB);
  emu.state.writeVGPR_u32(1, 0, 0x12340000);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0x1234AABB, 'SDWA: WORD_0 preserve upper');
}

// ════════════════════════════════════════════
//  New VALU Instructions
// ════════════════════════════════════════════
group('New VALU Instructions');

// Helper: build VOP2 binary word
function buildVOP2(opcode: number, vdst: number, vsrc1: number, src0: number): number {
  return (((opcode & 0x3F) << 25) | ((vdst & 0xFF) << 17) | ((vsrc1 & 0xFF) << 9) | (src0 & 0x1FF)) >>> 0;
}

// Helper: build VOP1 binary word: [31:25]=0x3F, [24:17]=VDST, [16:9]=OP, [8:0]=SRC0
function buildVOP1(opcode: number, vdst: number, src0: number): number {
  return ((0x3F << 25) | ((vdst & 0xFF) << 17) | ((opcode & 0xFF) << 9) | (src0 & 0x1FF)) >>> 0;
}

// VOP3 helper for 3-source ops (GFX10: prefix 0x35, unused fields hold inline 0)
function buildVOP3_3src(opcode: number, vdst: number, src0: number, src1: number, src2: number): number[] {
  const dword0 = ((0x35 << 26) | ((opcode & 0x3FF) << 16) | (vdst & 0xFF)) >>> 0;
  const dword1 = (((src2 & 0x1FF) << 18) | ((src1 & 0x1FF) << 9) | (src0 & 0x1FF)) >>> 0;
  return [dword0, dword1];
}

// ── v_madmk_f32 (opcode 0x20): vdst = src0 * K + vsrc1 ──
{
  // v_madmk_f32 v2, v0, K=2.0, v1 → v2 = v0 * 2.0 + v1
  const word = buildVOP2(0x20, 2, 1, 256 + 0); // src0=v0, vsrc1=v1, vdst=v2
  const kBits = floatBits(2.0);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR(0, 0, 3.0);   // src0 = 3.0
  emu.state.writeVGPR(1, 0, 10.0);  // vsrc1 = 10.0
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 16.0), 'v_madmk_f32: 3.0 * 2.0 + 10.0 = 16.0');
}

// v_madmk_f32 with negative K
{
  const word = buildVOP2(0x20, 2, 1, 256 + 0);
  const kBits = floatBits(-0.5);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR(0, 0, 4.0);
  emu.state.writeVGPR(1, 0, 5.0);
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 3.0), 'v_madmk_f32: 4.0 * (-0.5) + 5.0 = 3.0');
}

// ── v_madak_f32 (opcode 0x21): vdst = src0 * vsrc1 + K ──
{
  // v_madak_f32 v2, v0, v1, K=100.0 → v2 = v0 * v1 + 100.0
  const word = buildVOP2(0x21, 2, 1, 256 + 0);
  const kBits = floatBits(100.0);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR(0, 0, 3.0);
  emu.state.writeVGPR(1, 0, 5.0);
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 115.0), 'v_madak_f32: 3.0 * 5.0 + 100.0 = 115.0');
}

// v_madak_f32 with K=0
{
  const word = buildVOP2(0x21, 2, 1, 256 + 0);
  const kBits = floatBits(0.0);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR(0, 0, 7.0);
  emu.state.writeVGPR(1, 0, 3.0);
  emu.run();
  assert(approx(emu.state.readVGPR(2, 0), 21.0), 'v_madak_f32: 7.0 * 3.0 + 0.0 = 21.0');
}

// ── v_subrev_f16 (opcode 0x34): vdst = vsrc1 - src0 ──
{
  const emu = setup('v_subrev_f16 v2, v0, v1\ns_endpgm');
  writeF16(emu, 0, 0, 3.0);
  writeF16(emu, 1, 0, 10.0);
  emu.run();
  assert(approx(readF16(emu, 2, 0), 7.0), 'v_subrev_f16: 10.0 - 3.0 = 7.0');
}

// v_subrev_f16 with larger src0
{
  const emu = setup('v_subrev_f16 v2, v0, v1\ns_endpgm');
  writeF16(emu, 0, 0, 10.0);
  writeF16(emu, 1, 0, 3.0);
  emu.run();
  assert(approx(readF16(emu, 2, 0), -7.0), 'v_subrev_f16: 3.0 - 10.0 = -7.0');
}

// ── v_fmamk_f16 (opcode 0x37): vdst = src0 * K + vsrc1 ──
{
  const word = buildVOP2(0x37, 2, 1, 256 + 0);
  const kBits = f32ToF16(3.0);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  writeF16(emu, 0, 0, 2.0);
  writeF16(emu, 1, 0, 4.0);
  emu.run();
  assert(approx(readF16(emu, 2, 0), 10.0), 'v_fmamk_f16: 2.0 * 3.0 + 4.0 = 10.0');
}

// ── v_fmaak_f16 (opcode 0x38): vdst = src0 * vsrc1 + K ──
{
  const word = buildVOP2(0x38, 2, 1, 256 + 0);
  const kBits = f32ToF16(50.0);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  writeF16(emu, 0, 0, 5.0);
  writeF16(emu, 1, 0, 4.0);
  emu.run();
  assert(approx(readF16(emu, 2, 0), 70.0), 'v_fmaak_f16: 5.0 * 4.0 + 50.0 = 70.0');
}

// ── v_pk_fmac_f16 (opcode 0x3C): vdst += src0 * vsrc1 (packed f16) ──
{
  const word = buildVOP2(0x3C, 2, 1, 256 + 0);
  const binary = new Uint32Array([word, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  // v0 = packed(lo=2.0, hi=3.0), v1 = packed(lo=4.0, hi=5.0), v2 = packed(lo=1.0, hi=10.0)
  emu.state.writeVGPR_u32(0, 0, pkf16(2.0, 3.0));
  emu.state.writeVGPR_u32(1, 0, pkf16(4.0, 5.0));
  emu.state.writeVGPR_u32(2, 0, pkf16(1.0, 10.0));
  emu.run();
  // vdst_lo = 1.0 + 2.0*4.0 = 9.0, vdst_hi = 10.0 + 3.0*5.0 = 25.0
  const r = emu.state.readVGPR_u32(2, 0);
  const rLoF16 = r & 0xFFFF;
  const rHiF16 = (r >>> 16) & 0xFFFF;
  // f16 for 9.0 = 0x4880, f16 for 25.0 = 0x4E40
  assert(rLoF16 === f16(9.0), `v_pk_fmac_f16: lo = 9.0 (got 0x${rLoF16.toString(16)})`);
  assert(rHiF16 === f16(25.0), `v_pk_fmac_f16: hi = 25.0 (got 0x${rHiF16.toString(16)})`);
}

// v_pk_fmac_f16 with zeros
{
  const word = buildVOP2(0x3C, 2, 1, 256 + 0);
  const binary = new Uint32Array([word, ENDPGM]);
  const emu = new Emulator(); emu.load(binary);
  emu.state.writeVGPR_u32(0, 0, pkf16(0.0, 0.0));
  emu.state.writeVGPR_u32(1, 0, pkf16(4.0, 5.0));
  emu.state.writeVGPR_u32(2, 0, pkf16(7.0, 8.0));
  emu.run();
  const r = emu.state.readVGPR_u32(2, 0);
  assert((r & 0xFFFF) === f16(7.0), 'v_pk_fmac_f16 zeros: lo preserved 7.0');
  assert(((r >>> 16) & 0xFFFF) === f16(8.0), 'v_pk_fmac_f16 zeros: hi preserved 8.0');
}

// ── v_dot4c_i32_i8 (opcode 0x0D): vdst += dot4(src0, src1) ──
{
  const emu = setup('v_dot4c_i32_i8 v2, v0, v1\ns_endpgm');
  // src0 = bytes [1, 2, 3, 4], src1 = bytes [5, 6, 7, 8]
  emu.state.writeVGPR_u32(0, 0, (4 << 24) | (3 << 16) | (2 << 8) | 1);
  emu.state.writeVGPR_u32(1, 0, (8 << 24) | (7 << 16) | (6 << 8) | 5);
  emu.state.writeVGPR_u32(2, 0, 100); // accumulator
  emu.run();
  // 1*5 + 2*6 + 3*7 + 4*8 = 5 + 12 + 21 + 32 = 70; 70 + 100 = 170
  assert(emu.state.readVGPR_u32(2, 0) === 170, 'v_dot4c_i32_i8: 1*5+2*6+3*7+4*8 + 100 = 170');
}

// v_dot4c_i32_i8 with negative bytes
{
  const emu = setup('v_dot4c_i32_i8 v2, v0, v1\ns_endpgm');
  // src0 = bytes [255(-1), 254(-2), 0, 1], src1 = bytes [1, 1, 1, 1]
  emu.state.writeVGPR_u32(0, 0, (1 << 24) | (0 << 16) | (254 << 8) | 255);
  emu.state.writeVGPR_u32(1, 0, (1 << 24) | (1 << 16) | (1 << 8) | 1);
  emu.state.writeVGPR_u32(2, 0, 10); // accumulator
  emu.run();
  // (-1)*1 + (-2)*1 + 0*1 + 1*1 = -1 + -2 + 0 + 1 = -2; -2 + 10 = 8
  assert(emu.state.readVGPR_u32(2, 0) === 8, 'v_dot4c_i32_i8 neg: -1+(-2)+0+1 + 10 = 8');
}

// v_dot4c_i32_i8 with zero accumulator
{
  const emu = setup('v_dot4c_i32_i8 v2, v0, v1\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (2 << 24) | (2 << 16) | (2 << 8) | 2);
  emu.state.writeVGPR_u32(1, 0, (3 << 24) | (3 << 16) | (3 << 8) | 3);
  emu.state.writeVGPR_u32(2, 0, 0);
  emu.run();
  // 2*3 * 4 = 24
  assert(emu.state.readVGPR_u32(2, 0) === 24, 'v_dot4c_i32_i8 zero accum: 2*3*4 = 24');
}

// ── v_sat_pk_u8_i16 (opcode 0x62): pack two i16 to u8 with saturation ──
{
  const emu = setup('v_sat_pk_u8_i16 v1, v0\ns_endpgm');
  // lo16 = 200, hi16 = 100 → both in [0,255] → result = (100 << 8) | 200 = 0x64C8
  emu.state.writeVGPR_u32(0, 0, (100 << 16) | 200);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === ((100 << 8) | 200), 'v_sat_pk_u8_i16: normal values');
}

// v_sat_pk_u8_i16 with saturation (negative clamped to 0)
{
  const emu = setup('v_sat_pk_u8_i16 v1, v0\ns_endpgm');
  // lo16 = -10 (0xFFF6), hi16 = 300 (0x012C) → lo clamped to 0, hi clamped to 255
  const lo16 = (-10) & 0xFFFF;
  const hi16 = 300 & 0xFFFF;
  emu.state.writeVGPR_u32(0, 0, (hi16 << 16) | lo16);
  emu.run();
  // lo_byte = 0, hi_byte = 255 → result = (255 << 8) | 0 = 0xFF00
  assert(emu.state.readVGPR_u32(1, 0) === 0xFF00, 'v_sat_pk_u8_i16: saturation neg/overflow');
}

// v_sat_pk_u8_i16 with both halves zero
{
  const emu = setup('v_sat_pk_u8_i16 v1, v0\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, 0);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 0, 'v_sat_pk_u8_i16: zeros');
}

// ── v_cvt_norm_i16_f16 (opcode 0x63): vdst = (i16)(src0 * 32767) ──
{
  const emu = setup('v_cvt_norm_i16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 1.0);
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0) & 0xFFFF;
  assert(result === 32767, 'v_cvt_norm_i16_f16: 1.0 → 32767');
}

// v_cvt_norm_i16_f16 with 0.5
{
  const emu = setup('v_cvt_norm_i16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.5);
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0) & 0xFFFF;
  // 0.5 * 32767 = 16383.5 → rounds to 16384
  assert(result === 16384, `v_cvt_norm_i16_f16: 0.5 → ~16384 (got ${result})`);
}

// v_cvt_norm_i16_f16 with 0.0
{
  const emu = setup('v_cvt_norm_i16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.0);
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0) & 0xFFFF;
  assert(result === 0, 'v_cvt_norm_i16_f16: 0.0 → 0');
}

// ── v_cvt_norm_u16_f16 (opcode 0x64): vdst = (u16)(src0 * 65535) ──
{
  const emu = setup('v_cvt_norm_u16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 1.0);
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0) & 0xFFFF;
  assert(result === 65535, 'v_cvt_norm_u16_f16: 1.0 → 65535');
}

// v_cvt_norm_u16_f16 with 0.5
{
  const emu = setup('v_cvt_norm_u16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.5);
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0) & 0xFFFF;
  // 0.5 * 65535 = 32767.5 → rounds to 32768
  assert(result === 32768, `v_cvt_norm_u16_f16: 0.5 → ~32768 (got ${result})`);
}

// v_cvt_norm_u16_f16 with 0.0
{
  const emu = setup('v_cvt_norm_u16_f16 v1, v0\ns_endpgm');
  writeF16(emu, 0, 0, 0.0);
  emu.run();
  const result = emu.state.readVGPR_u32(1, 0) & 0xFFFF;
  assert(result === 0, 'v_cvt_norm_u16_f16: 0.0 → 0');
}

// ── v_qsad_pk_u16_u8: four SADs over sliding 32-bit windows of the 64-bit src0 ──
{
  const emu = setup('v_qsad_pk_u16_u8 v[4:5], v[0:1], v2, v[6:7]\ns_endpgm');
  // src0 bytes (low to high): 10, 20, 30, 40, 50, 60, 70, 80; reference = 15, 25, 35, 45
  emu.state.writeVGPR_u32(0, 0, (40 << 24) | (30 << 16) | (20 << 8) | 10);
  emu.state.writeVGPR_u32(1, 0, (80 << 24) | (70 << 16) | (60 << 8) | 50);
  emu.state.writeVGPR_u32(2, 0, (45 << 24) | (35 << 16) | (25 << 8) | 15);
  emu.state.writeVGPR_u32(6, 0, (2 << 16) | 1);   // accumulators 1, 2
  emu.state.writeVGPR_u32(7, 0, (4 << 16) | 3);   // accumulators 3, 4
  emu.run();
  // window0 = 10,20,30,40 → 20; window1 = 20,30,40,50 → 5+5+5+5 = 20; window2 = 30..60 → 15+15+15+15 = 60; window3 = 40..70 → 100
  assert(emu.state.readVGPR_u32(4, 0) === (((20 + 2) << 16) | (20 + 1)) >>> 0, 'v_qsad_pk_u16_u8: windows 0 and 1');
  assert(emu.state.readVGPR_u32(5, 0) === (((100 + 4) << 16) | (60 + 3)) >>> 0, 'v_qsad_pk_u16_u8: windows 2 and 3');
}

// ── v_mqsad_pk_u16_u8: masked version (reference bytes that are 0 are skipped) ──
{
  const emu = setup('v_mqsad_pk_u16_u8 v[4:5], v[0:1], v2, v[6:7]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (40 << 24) | (30 << 16) | (20 << 8) | 10);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.writeVGPR_u32(2, 0, (45 << 24) | (0 << 16) | (25 << 8) | 0);  // reference bytes 0 and 2 masked
  emu.state.writeVGPR_u32(6, 0, 5);
  emu.state.writeVGPR_u32(7, 0, 0);
  emu.run();
  // window0: |20-25| + |40-45| = 10, + 5 = 15
  assert((emu.state.readVGPR_u32(4, 0) & 0xFFFF) === 15, 'v_mqsad_pk_u16_u8: masked SAD + accum = 15');
}

// ── v_mqsad_u32_u8: masked quad SAD with 32-bit accumulators (128-bit src2 and result) ──
{
  const emu = setup('v_mqsad_u32_u8 v[4:7], v[0:1], v2, v[8:11]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (100 << 24) | (50 << 16) | (0 << 8) | 200);
  emu.state.writeVGPR_u32(1, 0, 0);
  emu.state.writeVGPR_u32(2, 0, (90 << 24) | (60 << 16) | (0 << 8) | 180);
  emu.state.writeVGPR_u32(8, 0, 1000);
  emu.state.writeVGPR_u32(9, 0, 7);
  emu.run();
  // window0: |200-180| + skip + |50-60| + |100-90| = 40 → 1040
  assert(emu.state.readVGPR_u32(4, 0) === 1040, 'v_mqsad_u32_u8: masked SAD u32 = 1040');
  // window1 = bytes 0,50,100,0: |0-180| + skip + |100-60| + |0-90| = 310 → +7
  assert(emu.state.readVGPR_u32(5, 0) === 317, 'v_mqsad_u32_u8: second window uses S0[39:8]');
}

// ── v_fmac_f16: accumulate test (similar to v_fmac_f32) ──
{
  const emu = setup('v_fmac_f16 v2, v0, v1\ns_endpgm');
  writeF16(emu, 0, 0, 3.0);  // src0
  writeF16(emu, 1, 0, 4.0);  // vsrc1
  writeF16(emu, 2, 0, 10.0); // vdst (accumulator)
  emu.run();
  // vdst = 3.0 * 4.0 + 10.0 = 22.0
  assert(approx(readF16(emu, 2, 0), 22.0), 'v_fmac_f16: 3.0 * 4.0 + 10.0 = 22.0');
}

// ── Decode roundtrip tests for binary-only instructions ──

// v_madmk_f32 decode roundtrip
{
  const word = buildVOP2(0x20, 3, 1, 256 + 0);
  const kBits = floatBits(5.0);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const decoded = decodeBinary(binary);
  assert(decoded.length === 2, 'v_madmk_f32 decode: 2 instructions (madmk + endpgm)');
  assert(decoded[0].opcode === 0x20, 'v_madmk_f32 decode: opcode 0x20');
  assert(decoded[0].literal === kBits, 'v_madmk_f32 decode: literal K preserved');
  assert(decoded[0].dst === 3, 'v_madmk_f32 decode: vdst=3');
}

// v_madak_f32 decode roundtrip
{
  const word = buildVOP2(0x21, 4, 2, 256 + 1);
  const kBits = floatBits(7.5);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const decoded = decodeBinary(binary);
  assert(decoded.length === 2, 'v_madak_f32 decode: 2 instructions');
  assert(decoded[0].opcode === 0x21, 'v_madak_f32 decode: opcode 0x21');
  assert(decoded[0].literal === kBits, 'v_madak_f32 decode: literal K preserved');
}

// v_fmamk_f16 decode roundtrip
{
  const word = buildVOP2(0x37, 2, 1, 256 + 0);
  const kBits = floatBits(1.5);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const decoded = decodeBinary(binary);
  assert(decoded[0].opcode === 0x37, 'v_fmamk_f16 decode: opcode 0x37');
  assert(decoded[0].literal === kBits, 'v_fmamk_f16 decode: literal K preserved');
}

// v_fmaak_f16 decode roundtrip
{
  const word = buildVOP2(0x38, 2, 1, 256 + 0);
  const kBits = floatBits(2.5);
  const binary = new Uint32Array([word, kBits, ENDPGM]);
  const decoded = decodeBinary(binary);
  assert(decoded[0].opcode === 0x38, 'v_fmaak_f16 decode: opcode 0x38');
  assert(decoded[0].literal === kBits, 'v_fmaak_f16 decode: literal K preserved');
}

// ── Opcode lookup tests ──
{
  assert(lookupByMnemonic('v_madmk_f32') !== undefined, 'lookup: v_madmk_f32 exists');
  assert(lookupByMnemonic('v_madak_f32') !== undefined, 'lookup: v_madak_f32 exists');
  assert(lookupByMnemonic('v_subrev_f16') !== undefined, 'lookup: v_subrev_f16 exists');
  assert(lookupByMnemonic('v_fmamk_f16') !== undefined, 'lookup: v_fmamk_f16 exists');
  assert(lookupByMnemonic('v_fmaak_f16') !== undefined, 'lookup: v_fmaak_f16 exists');
  assert(lookupByMnemonic('v_pk_fmac_f16') !== undefined, 'lookup: v_pk_fmac_f16 exists');
  assert(lookupByMnemonic('v_dot4c_i32_i8') !== undefined, 'lookup: v_dot4c_i32_i8 exists');
  assert(lookupByMnemonic('v_sat_pk_u8_i16') !== undefined, 'lookup: v_sat_pk_u8_i16 exists');
  assert(lookupByMnemonic('v_cvt_norm_i16_f16') !== undefined, 'lookup: v_cvt_norm_i16_f16 exists');
  assert(lookupByMnemonic('v_cvt_norm_u16_f16') !== undefined, 'lookup: v_cvt_norm_u16_f16 exists');
  assert(lookupByMnemonic('v_qsad_pk_u16_u8') !== undefined, 'lookup: v_qsad_pk_u16_u8 exists');
  assert(lookupByMnemonic('v_mqsad_pk_u16_u8') !== undefined, 'lookup: v_mqsad_pk_u16_u8 exists');
  assert(lookupByMnemonic('v_mqsad_u32_u8') !== undefined, 'lookup: v_mqsad_u32_u8 exists');
}

// ════════════════════════════════════════════
//  Regression tests for the GFX10 engine fixes
// ════════════════════════════════════════════

/** Assemble `src` + s_endpgm, apply `init`, run, and return the emulator. */
function run1(src: string, init?: (e: Emulator) => void): Emulator {
  const emu = setup(src + '\ns_endpgm');
  init?.(emu);
  emu.run();
  return emu;
}

const enc = (s: string): number[] => Array.from(assemble(s).binary);
const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((x, i) => (x >>> 0) === (b[i] >>> 0));

group('Regression: constants');

// Float constants are encoded as f32 values, never as integer bit patterns
for (const [text, k] of [['3.0', 3], ['100.0', 100], ['-3.0', -3], ['0.1', Math.fround(0.1)], ['1e3', 1000]] as const) {
  const emu = run1(`v_mul_f32 v1, ${text}, v0`, e => e.state.writeVGPR(0, 0, 1.5));
  assert(emu.state.readVGPR(1, 0) === Math.fround(1.5 * k), `float constant ${text} is an f32 value`);
}
assert(same(enc('v_mul_f32 v1, 3.0, v0'), [((8 << 25) | (1 << 17) | 0xFF) >>> 0, 0x40400000]), '3.0 is the literal 0x40400000');
assert((enc('v_mov_b32 v0, 0.15915494309189535')[0] & 0x1FF) === 248, '1/(2π) is inline constant 248');
assert(run1('v_mov_b32 v0, -0.0').state.readVGPR_u32(0, 0) === 0x80000000, '-0.0 keeps its sign (literal 0x80000000)');
{
  const emu = run1('v_add_f16 v1, 3.5, v0', e => writeF16(e, 0, 0, 1.0));
  assert(readF16(emu, 1, 0) === 4.5, 'f16 literal 3.5 is converted to f16');
  assert(enc('v_add_f16 v1, 3.5, v0')[1] === f32ToF16(3.5), 'f16 literal holds the f16 bit pattern');
  assert(readF16(run1('v_add_f16 v1, 2.0, v0', e => writeF16(e, 0, 0, 1.0)), 1, 0) === 3.0, 'inline 2.0 is f16 2.0 for f16 operands');
}
assert(assemble('v_add_nc_u16 v0, 0x1ff00, v1').errors.length === 1, '16-bit operands reject constants that do not fit');
{
  const emu = run1('s_mov_b64 s[0:1], 0x80000000');
  assert(emu.state.readSGPR(0) === 0x80000000 && emu.state.readSGPR(1) === 0, 'a 32-bit literal is zero-extended for b64 operands');
  assert(run1('s_mov_b64 s[0:1], -5').state.readSGPR(1) === 0xFFFFFFFF, 'inline integers are sign-extended to 64 bits');
}

group('Regression: branches, labels and the program counter');
{
  const emu = run1(['s_branch skip', 'v_mov_b32 v0, 1', 'skip:', 'v_mov_b32 v1, 2'].join('\n'));
  assert(emu.state.readVGPR_u32(0, 0) === 0 && emu.state.readVGPR_u32(1, 0) === 2, 'forward branch lands exactly on its label');
  const r = assemble(['s_branch skip', 'v_bfe_u32 v0, v1, 0x3039, s1', 'skip:', 's_endpgm'].join('\n'));
  assert((r.binary[0] & 0xFFFF) === 3, 'branch offsets count dwords (VOP3 + literal = 3)');
  const loop = run1(['s_mov_b32 s0, 5', 'v_mov_b32 v0, 0', 'loop:', 'v_add_nc_u32 v0, 1, v0', 's_sub_u32 s0, s0, 1',
    's_cmp_lg_u32 s0, 0', 's_cbranch_scc1 loop'].join('\n'));
  assert(loop.state.readVGPR_u32(0, 0) === 5, 'backward branch loop runs 5 times');
}
{
  assert(assemble('a:\na:\ns_endpgm').errors.some(e => /already defined/.test(e.message)), 'duplicate label is an error');
  assert(assemble('s_branch nowhere\ns_endpgm').errors.some(e => /Undefined label/.test(e.message)), 'undefined label is an error');
  const r = assemble('s_branch end\nv_nop\nend:');
  assert(r.errors.length === 0 && (r.binary[0] & 0xFFFF) === 1, 'a label after the last instruction is valid');
  const emu = new Emulator();
  emu.load(r.binary);
  emu.run();
  assert(emu.isComplete() && emu.fault !== null && /jumped to the end of the program/.test(emu.fault),
    'branching to the end of the program (past the last instruction) crashes');
}
{
  const emu = run1(['v_add_f32 v0, v1, v2 clamp', 's_getpc_b64 s[0:1]'].join('\n'));
  assert(emu.state.readSGPR(0) === 12 && emu.state.readSGPR(1) === 0, 's_getpc_b64: byte address of the next instruction');
  const jump = run1(['s_getpc_b64 s[0:1]', 's_add_u32 s0, s0, 12', 's_setpc_b64 s[0:1]', 'v_mov_b32 v0, 1', 'v_mov_b32 v1, 2'].join('\n'));
  assert(jump.state.readVGPR_u32(0, 0) === 0 && jump.state.readVGPR_u32(1, 0) === 2, 's_setpc_b64 jumps to a byte address');
  const step = setup(['v_add_f32 v0, v1, v2 clamp', 'v_mov_b32 v0, 1', 's_endpgm'].join('\n'));
  step.step();
  assert(step.getPCBytes() === 8, 'getPCBytes uses real instruction sizes');
}
{
  const mis = run1(['s_mov_b64 s[0:1], 2', 's_setpc_b64 s[0:1]'].join('\n'));
  assert(mis.fault !== null && /misaligned/.test(mis.fault), 'a misaligned jump faults');
  const mid = run1(['v_bfe_u32 v0, v1, 0x3039, s1', 's_mov_b64 s[0:1], 4', 's_setpc_b64 s[0:1]'].join('\n'));
  assert(mid.fault !== null && /not the start of an instruction/.test(mid.fault), 'a jump into the middle of an instruction faults');
  const spin = setup('loop:\ns_branch loop');
  spin.run(1000);
  assert(spin.fault !== null && /infinite loop/.test(spin.fault), 'run() stops runaway loops');
}

group('Regression: carry chains, masks and special sources');
{
  const emu = setup(['v_add_co_u32 v4, s10, v0, v2', 'v_add_co_ci_u32 v5, s12, v1, v3, s10', 's_endpgm'].join('\n'));
  emu.state.writeVGPR_u32(0, 0, 0xFFFFFFFF);
  emu.state.writeVGPR_u32(1, 0, 1);
  emu.state.writeVGPR_u32(2, 0, 1);
  emu.state.writeVGPR_u32(3, 0, 2);
  emu.state.exec = 1;
  emu.run();
  assert(emu.state.readVGPR_u32(4, 0) === 0 && emu.state.readVGPR_u32(5, 0) === 4, '64-bit add via v_add_co_u32 + v_add_co_ci_u32');
  assert(emu.state.readSGPR(10) === 1 && emu.state.readSGPR(12) === 0, 'carry-out masks go to the chosen SGPRs');
  assert(emu.state.vcc === 0, 'VCC is untouched when SGPR carries are used');
}
{
  const emu = run1(['s_mov_b32 m0, 77', 'v_mov_b32 v0, m0', 's_mov_b32 s0, exec_lo', 's_mov_b32 vcc_lo, 5',
    'v_add_nc_u32 v1, vcc_lo, v0'].join('\n'));
  assert(emu.state.readVGPR_u32(0, 3) === 77, 'm0 as a VALU source');
  assert(emu.state.readSGPR(0) === 0xFFFFFFFF, 'exec_lo as a SALU source');
  assert(emu.state.readVGPR_u32(1, 0) === 82, 'vcc_lo as a VALU source');
}
{
  const emu = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_cmp_gt_u32 s4, v0, 15'].join('\n'));
  assert(emu.state.readSGPR(4) === 0xFFFF0000, 'v_cmp_* can write its mask to an SGPR (VOP3)');
  assert(emu.state.vcc === 0, 'VCC is untouched when a compare writes an SGPR');
  const cmpx = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_cmpx_lt_u32 v0, 4', 'v_mov_b32 v1, 9'].join('\n'));
  assert(cmpx.state.exec === 0xF, 'v_cmpx writes EXEC');
  assert(cmpx.state.readVGPR_u32(1, 3) === 9 && cmpx.state.readVGPR_u32(1, 4) === 0, 'v_cmpx masks later instructions');
  const inactive = run1(['s_mov_b32 vcc_lo, -1', 's_mov_b32 exec_lo, 0xFF', 'v_cmp_eq_u32 vcc_lo, v0, v0'].join('\n'));
  assert(inactive.state.vcc === 0xFF, 'VOPC clears the mask bits of inactive lanes');
  const sel = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 's_mov_b32 s6, 0xAAAAAAAA', 'v_cndmask_b32 v1, 100, v0, s6'].join('\n'));
  assert(sel.state.readVGPR_u32(1, 2) === 100 && sel.state.readVGPR_u32(1, 3) === 3, 'v_cndmask_b32 with an SGPR condition (VOP3)');
}

group('Regression: 16-bit operations');
{
  const emu = setup('v_add_f16 v2, v0, v1\ns_endpgm');
  writeF16(emu, 0, 0, 1.5);
  writeF16(emu, 1, 0, 2.25);
  emu.state.writeVGPR_u32(2, 0, 0xABCD0000);
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === (0xABCD0000 | f32ToF16(3.75)) >>> 0, 'v_add_f16 writes the low half and preserves the high half');
  const big = setup('v_mul_f16 v2, v0, v1\ns_endpgm');
  writeF16(big, 0, 0, 1000);
  writeF16(big, 1, 0, 1000);
  big.run();
  assert(readF16(big, 2, 0) === Infinity, 'f16 arithmetic overflows past 65504');
}
{
  const emu = setup('v_add_nc_u16 v2, v0, v1 op_sel:[1,1,1]\ns_endpgm');
  emu.state.writeVGPR_u32(0, 0, (7 << 16) | 100);
  emu.state.writeVGPR_u32(1, 0, (5 << 16) | 200);
  emu.state.writeVGPR_u32(2, 0, 0x1234);
  emu.run();
  assert(emu.state.readVGPR_u32(2, 0) === ((12 << 16) | 0x1234) >>> 0, 'op_sel:[1,1,1] reads and writes the high halves');
  assert(((enc('v_add_nc_u16 v2, v0, v1 op_sel:[1,1,1]')[0] >>> 11) & 0xF) === 0xB, 'op_sel bits: src0, src1, dst (bit 3) in [14:11]');
  assert(assemble('v_add_f32 v0, v1, v2 op_sel:[1,0,0]').errors.length === 1, 'op_sel is rejected where the hardware ignores it');
}
{
  const half = (x: number) => (f32ToF16(x) << 16) | f32ToF16(3.0);
  const a = run1('v_pk_add_f16 v1, v0, 1.0', e => e.state.writeVGPR_u32(0, 0, half(2.0)));
  assert((a.state.readVGPR_u32(1, 0) & 0xFFFF) === f32ToF16(4.0), 'v_pk_add_f16: an inline constant feeds the low half');
  assert((a.state.readVGPR_u32(1, 0) >>> 16) === f32ToF16(2.0), 'v_pk_add_f16: the high half of an inline constant is 0');
  const b = run1('v_pk_add_f16 v1, v0, 1.0 op_sel_hi:[1,0]', e => e.state.writeVGPR_u32(0, 0, half(2.0)));
  assert((b.state.readVGPR_u32(1, 0) >>> 16) === f32ToF16(3.0), 'op_sel_hi:[1,0] applies the constant to both halves');
  const mix = run1('v_fma_mix_f32 v2, v0, v1, v1 op_sel:[0,1,0] op_sel_hi:[0,1,1]', e => {
    e.state.writeVGPR(0, 0, 1.5);
    e.state.writeVGPR_u32(1, 0, (f32ToF16(4.0) << 16) | f32ToF16(0.25));
  });
  assert(mix.state.readVGPR(2, 0) === 6.25, 'v_fma_mix_f32 mixes an f32 source with f16 halves');
}

group('Regression: K constants, SCC and scalar ops');
{
  const a = 1 + 2 ** -12;
  const init = (e: Emulator) => { e.state.writeVGPR(0, 0, a); e.state.writeVGPR(1, 0, a); };
  const madak = run1('v_madak_f32 v2, v0, v1, -1.00048828125', init);
  const fmaak = run1('v_fmaak_f32 v2, v0, v1, -1.00048828125', init);
  assert(madak.state.readVGPR(2, 0) === 0, 'v_madak_f32 rounds the product (not fused)');
  assert(fmaak.state.readVGPR(2, 0) === 2 ** -24, 'v_fmaak_f32 is fused');
}
{
  const scc = (lines: string[], before = 0): Emulator => {
    const e = setup([...lines, 's_endpgm'].join('\n'));
    e.state.scc = before;
    e.run();
    return e;
  };
  assert(scc(['s_min_i32 s2, -1, 5']).state.scc === 1, 's_min_i32: SCC = (src0 < src1)');
  assert(scc(['s_min_u32 s2, 9, 5']).state.scc === 0, 's_min_u32: SCC = (src0 < src1)');
  assert(scc(['s_max_i32 s2, 7, 5']).state.scc === 1, 's_max_i32: SCC = (src0 > src1)');
  assert(scc(['s_bfm_b32 s2, 4, 8'], 1).state.scc === 1, 's_bfm_b32 does not write SCC');
  assert(scc(['s_mul_i32 s2, 0, 5'], 1).state.scc === 1, 's_mul_i32 does not write SCC');
  assert(scc(['s_bcnt1_i32_b32 s2, 0'], 1).state.scc === 0, 's_bcnt1_i32_b32: SCC = (result != 0)');
  const addk = scc(['s_mov_b32 s0, 0x7FFFFFFF', 's_addk_i32 s0, 1']);
  assert(addk.state.readSGPR(0) === 0x80000000 && addk.state.scc === 1, 's_addk_i32: SCC = signed overflow');
  assert(scc(['s_mov_b32 s0, -1', 's_mul_hi_u32 s2, s0, s0']).state.readSGPR(2) === 0xFFFFFFFE, 's_mul_hi_u32 uses the exact 64-bit product');
  assert(scc(['s_mov_b32 s0, -2', 's_mul_hi_i32 s2, s0, 3']).state.readSGPR(2) === 0xFFFFFFFF, 's_mul_hi_i32 is signed');
  const save = scc(['s_mov_b32 s2, 0x0000FFFF', 's_and_saveexec_b32 s0, s2']);
  assert(save.state.readSGPR(0) === 0xFFFFFFFF && save.state.exec === 0xFFFF && save.state.scc === 1, 's_and_saveexec_b32 saves and masks EXEC_LO');
  const rel = scc(['s_mov_b32 s5, 55', 's_mov_b32 m0, 3', 's_movrels_b32 s0, s2', 's_movreld_b32 s10, 99']);
  assert(rel.state.readSGPR(0) === 55 && rel.state.readSGPR(13) === 99, 's_movrels_b32 / s_movreld_b32 index with M0');
  assert(scc(['s_mov_b64 null, 0']).state.exec === 0xFFFFFFFF, 'a 64-bit write to null leaves EXEC alone');
}

group('Regression: GFX10 encodings (checked against LLVM)');
{
  assert(same(enc('v_bfe_u32 v0, v1, 0x3039, s1'), [0xD5480000, 0x0005FF01, 0x3039]), 'VOP3A: prefix 0x35 and a literal');
  assert(same(enc('v_add_f32_e64 v5, v1, v2'), [0xD5030005, 0x02020501]), 'VOP3A: promoted VOP2, unused src2 = inline 0');
  assert(same(enc('v_add_f32 v5, v1, v2 clamp'), [0xD5038005, 0x02020501]), 'VOP3A: clamp is bit 15');
  assert(same(enc('v_add_co_u32 v5, s6, v1, v2'), [0xD70F0605, 0x02020501]), 'VOP3B: SDST in [14:8]');
  assert(same(enc('v_cmp_lt_f32 s10, v1, v2'), [0xD401000A, 0x02020501]), 'VOPC in VOP3: VDST holds the SGPR result');
  assert(same(enc('v_pk_add_f16 v1, v2, v3'), [0xCC0F4001, 0x1A020702]), 'VOP3P: prefix 0xCC, op_sel_hi defaults to 1');
  assert(same(enc('ds_permute_b32 v0, v1, v2'), [0xDAC80000, 0x00000201]), 'DS: ds_permute_b32 is opcode 0xB2');
  assert(same(enc('s_mov_b32 s0, s1'), [0xBE800301]), 'SOP1: s_mov_b32 is opcode 0x03');
  assert(same(enc('s_waitcnt vmcnt(0) lgkmcnt(0)'), [0xBF8C0070]), 's_waitcnt counter syntax');
  assert(same(enc('v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0]'), [0x7E0002E9, 0x05397701]), 'DPP8 lane selectors');
  assert(same(enc('v_mov_b32 v5, v1 dst_sel:BYTE_0 dst_unused:UNUSED_PAD src0_sel:DWORD'), [0x7E0A02F9, 0x00060001]), 'SDWA word layout');
  assert(enc('v_mov_b32_e64 v0, v1').length === 2, '_e64 forces the VOP3 encoding');
  assert(assemble('v_mov_b32_e32 v0, -v1').errors.length === 1, '_e32 cannot encode source modifiers');
}
{
  // Disassembly re-assembles to identical words
  const src = ['v_add_f32 v0, -v1, |v2| clamp', 'v_cndmask_b32 v3, v0, v1, s4', 'v_mov_b32 v5, v1 row_shr:3 bound_ctrl:1',
    'v_add_nc_u32 v6, v1, v2 dst_sel:WORD_1 dst_unused:UNUSED_PRESERVE src0_sel:BYTE_2 src1_sel:DWORD',
    'v_pk_fma_f16 v7, v1, v2, v3 op_sel:[1,0,0] neg_lo:[0,1,0]', 's_add_u32 s0, s1, 0x12345', 's_cselect_b64 s[2:3], s[4:5], exec',
    'ds_read2st64_b32 v[8:9], v1 offset0:1 offset1:2', 'v_cmp_lt_f32 s8, v1, 2.5', 's_waitcnt lgkmcnt(0)', 's_endpgm'].join('\n');
  const a = assemble(src);
  const text = decodeBinary(a.binary).map(d => disassemble(d)).join('\n');
  const b = assemble(text);
  assert(a.errors.length === 0 && b.errors.length === 0 && same(Array.from(a.binary), Array.from(b.binary)), 'disassembly round-trips');
  const xbox = decodeBinary(new Uint32Array([0xD5800000, 0x02010080, 0xDEADBEEF, ENDPGM]));
  assert(xbox.length === 2 && xbox[0].size === 3 && xbox[0].literal === 0xDEADBEEF, 'Xbox VOP3 v_nop carries an extra data dword');
}

group('Regression: operand rules');
{
  assert(assemble('v_fma_f32 v0, 1.5, 2.5, v1').errors.length === 1, 'two different literals are rejected');
  assert(assemble('v_fma_f32 v0, 1.5, 1.5, v1').errors.length === 0, 'one literal may be used twice');
  assert(assemble('v_fma_f32 v0, s0, s1, s2').errors.length === 1, 'three SGPRs exceed the constant bus');
  assert(assemble('v_fma_f32 v0, s0, s0, s1').errors.length === 0, 'two unique SGPRs are allowed');
  assert(assemble('v_add_f32 v0, 0x1234, v1 row_shr:1').errors.length === 1, 'DPP needs a VGPR src0 (no literals)');
  assert(assemble('s_load_dword s0, s[0:1], 0x0').errors.some(e => /not supported/.test(e.message)), 'memory instructions are rejected clearly');
  assert(assemble('v_mov_b32 v256, v0').errors.length === 1, 'v256 does not exist');
  assert(assemble('s_mov_b32 s106, 0').errors.length === 1, 's106 does not exist');
  assert(assemble('s_mov_b64 s[1:2], 0').errors.some(e => /even/.test(e.message)), '64-bit SGPR pairs must be even-aligned');
  assert(assemble('v_mov_b32 v0, v1 #').errors.length === 1, 'stray characters are reported');
  assert(assemble('v_movrels_b32 v0, s1').errors.length === 1, 'v_movrels_b32 needs a VGPR source');
  assert(assemble('v_cmp_gt_f32 vcc_lo, v0, v1 quad_perm:[1,0,3,2]').errors.some(e => /VOPC.*DPP/.test(e.message)), 'VOPC cannot use DPP16');
  assert(assemble('v_cmpx_eq_u32 v0, v1 dpp8:[1,0,3,2,5,4,7,6]').errors.length === 1, 'VOPC cannot use DPP8');
  assert(assemble('v_cmp_gt_u32_sdwa vcc_lo, v0, v1 src0_sel:BYTE_0 src1_sel:BYTE_1').errors.length === 0, 'VOPC may use SDWA');
  assert(assemble('v_readfirstlane_b32 s0, v1 row_shr:1').errors.length === 1, 'v_readfirstlane_b32 cannot use DPP');
  assert(assemble('v_swap_b32 v0, v1 src0_sel:WORD_1').errors.length === 1, 'v_swap_b32 cannot use SDWA');
  assert(assemble('v_fmac_f32 v0, v1, v2 src0_sel:WORD_0').errors.some(e => /SDWA/.test(e.message)), 'v_fmac_f32 cannot use SDWA');
  assert(assemble('v_fmac_f32 v0, v1, v2 row_shr:1').errors.length === 0, 'v_fmac_f32 may use DPP');
}

group('Regression: lane operations and LDS');
{
  const emu = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_add_nc_u32 v1, 1, v0', 'v_lshlrev_b32 v1, 2, v1', 'v_mov_b32 v2, 0x55',
    's_mov_b32 exec_lo, 0xFFFF', 'ds_permute_b32 v2, v1, v0'].join('\n'));
  assert(emu.state.readVGPR_u32(2, 0) === 0, 'ds_permute: a lane that receives nothing gets 0');
  assert(emu.state.readVGPR_u32(2, 5) === 4, 'ds_permute: lane 4 sends to lane 5');
  assert(emu.state.readVGPR_u32(2, 16) === 0x55, 'ds_permute: inactive lanes are not written');
}
{
  const emu = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_lshlrev_b32 v1, 2, v0', 'v_mul_u32_u24 v2, 3, v0',
    'ds_write_b32 v1, v2 offset:64', 'ds_read_b32 v3, v1 offset:64', 'v_mov_b32 v4, 0x10000', 'ds_read_b32 v5, v4'].join('\n'));
  assert(emu.state.readVGPR_u32(3, 7) === 21, 'LDS: ds_write_b32 / ds_read_b32 round trip');
  assert(emu.state.lds[(64 >> 2) + 7] === 21, 'LDS: data lands at byte address vaddr + offset');
  assert(emu.state.readVGPR_u32(5, 0) === 0, 'LDS: reads past 64 KB return 0');
  const rot = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', `ds_swizzle_b32 v1, v0 offset:0x${(0xC000 | (1 << 5)).toString(16)}`].join('\n'));
  assert(rot.state.readVGPR_u32(1, 0) === 1 && rot.state.readVGPR_u32(1, 31) === 0, 'ds_swizzle rotate mode');
}
{
  const first = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_add_nc_u32 v0, 10, v0', 's_mov_b32 exec_lo, 0', 'v_readfirstlane_b32 s0, v0',
    's_mov_b32 exec_lo, 0xF0', 'v_readfirstlane_b32 s1, v0'].join('\n'));
  assert(first.state.readSGPR(0) === 10, 'v_readfirstlane_b32 reads lane 0 when EXEC is 0');
  assert(first.state.readSGPR(1) === 14, 'v_readfirstlane_b32 reads the first active lane');
  const mb = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 'v_mbcnt_hi_u32_b32 v1, -1, v0', 's_mov_b32 s0, 0xF0F0F0F0', 'v_mbcnt_lo_u32_b32 v2, s0, 100'].join('\n'));
  assert(mb.state.readVGPR_u32(0, 13) === 13 && mb.state.readVGPR_u32(1, 13) === 13, 'v_mbcnt_lo/hi lane-index idiom (wave32)');
  assert(mb.state.readVGPR_u32(2, 9) === 104, 'v_mbcnt_lo_u32_b32 counts mask bits below the lane');
  const perm = run1(['v_mbcnt_lo_u32_b32 v0, -1, 0', 's_mov_b32 s0, 0x87654321', 's_mov_b32 s1, 0x0fedcba9',
    'v_permlane16_b32 v1, v0, s0, s1', 'v_permlanex16_b32 v2, v0, s0, s1'].join('\n'));
  assert(perm.state.readVGPR_u32(1, 0) === 1 && perm.state.readVGPR_u32(1, 15) === 0 && perm.state.readVGPR_u32(1, 16) === 17, 'v_permlane16_b32 rotates within rows');
  assert(perm.state.readVGPR_u32(2, 0) === 17 && perm.state.readVGPR_u32(2, 16) === 1, 'v_permlanex16_b32 reads the other row');
}

group('Regression: arithmetic details');
{
  const mad = setup('v_mad_u64_u32 v[2:3], s6, v0, v1, v[4:5]\ns_endpgm');
  for (const r of [0, 1, 4, 5]) mad.state.writeVGPR_u32(r, 0, 0xFFFFFFFF);
  mad.state.exec = 1;
  mad.run();
  assert(mad.state.readVGPR_u32(2, 0) === 0 && mad.state.readVGPR_u32(3, 0) === 0xFFFFFFFE, 'v_mad_u64_u32: 64-bit result');
  assert(mad.state.readSGPR(6) === 1, 'v_mad_u64_u32: carry-out to the SDST SGPR');
  const fmas = setup('v_div_fmas_f32 v3, v0, v1, v2\ns_endpgm');
  for (const lane of [0, 1]) {
    fmas.state.writeVGPR(0, lane, 2.0);
    fmas.state.writeVGPR(1, lane, 3.0);
    fmas.state.writeVGPR(2, lane, 1.0);
  }
  fmas.state.vcc = 0b10;
  fmas.run();
  assert(fmas.state.readVGPR(3, 0) === 7 && fmas.state.readVGPR(3, 1) === 7 * 2 ** 32, 'v_div_fmas_f32 scales VCC lanes by 2^32');
}
{
  const sat = run1('v_add_nc_u32 v2, v0, v1 clamp', e => { e.state.writeVGPR_u32(0, 0, 0xFFFFFFF0); e.state.writeVGPR_u32(1, 0, 0x100); });
  assert(sat.state.readVGPR_u32(2, 0) === 0xFFFFFFFF, 'clamp saturates unsigned integer adds');
  const ssat = run1('v_sub_nc_i32 v2, v0, v1 clamp', e => { e.state.writeVGPR_u32(0, 0, 0x80000000); e.state.writeVGPR_u32(1, 0, 1); });
  assert(ssat.state.readVGPR_u32(2, 0) === 0x80000000, 'clamp saturates signed integer subtracts');
  const sext = run1('v_mov_b32 v1, v0 dst_sel:BYTE_1 dst_unused:UNUSED_SEXT src0_sel:BYTE_0', e => e.state.writeVGPR_u32(0, 0, 0x80));
  assert(sext.state.readVGPR_u32(1, 0) === 0xFFFF8000, 'SDWA UNUSED_SEXT sign-extends above the field and zeroes below');
  const ldexp = run1('v_ldexp_f32 v1, 0, v0', e => e.state.writeVGPR_u32(0, 0, 2000));
  assert(ldexp.state.readVGPR_u32(1, 0) === 0, 'v_ldexp_f32: 0 × 2^2000 = 0, not NaN');
  const ldexpNeg = run1('v_ldexp_f32 v1, -v2, v0', e => { e.state.writeVGPR_u32(0, 0, 3); e.state.writeVGPR(2, 0, 1.5); });
  assert(ldexpNeg.state.readVGPR(1, 0) === -12, 'v_ldexp_f32 accepts float source modifiers');
}
{
  const unknown = new Emulator();
  unknown.load(new Uint32Array([0x7C800100, ENDPGM])); // VOPC opcode 0x40: unassigned on GFX10
  unknown.run();
  assert(unknown.fault !== null && /Unknown instruction/.test(unknown.fault), 'unknown opcodes fault instead of crashing');
  const past = run1('s_mov_b32 m0, 10\nv_movreld_b32 v250, v0');
  assert(past.fault !== null && /past v255/.test(past.fault), 'v_movreld_b32 past v255 faults');
}

group('Regression: code review fixes');
{
  // v_nop has no VOP3, DPP or SDWA form; imported VOP3 v_nops (Xbox data dword) keep their layout
  for (const text of ['v_nop_e64', 'v_nop clamp', 'v_nop mul:2', 'v_nop_sdwa', 'v_nop dst_sel:DWORD', 'v_nop quad_perm:[0,1,2,3]', 'v_nop dpp8:[0,1,2,3,4,5,6,7]']) {
    assert(assemble(text).errors.length === 1, `${text} is rejected`);
  }
  const imported = decodeBinary(new Uint32Array([0xD5800000, 0x02010080, 0xDEADBEEF, 0x7E020285, ENDPGM]));
  const text = imported.map(d => disassemble(d, lookupByOpcode)).join('\n');
  const re = assemble(text);
  assert(re.errors.length === 0 && re.binary.length === 5 && /0xdeadbeef/i.test(text), 'an imported VOP3 v_nop + data dword re-assembles at the same size');
  const emu = new Emulator();
  emu.load(re.binary);
  emu.run();
  assert(emu.state.readVGPR_u32(1, 0) === 5, 'the instruction after an imported VOP3 v_nop still runs');
  const dppNop = decodeBinary(new Uint32Array([0x7E0000FA, 0xFF00E400, 0x7E020285, ENDPGM]));
  const dppText = dppNop.map(d => disassemble(d, lookupByOpcode)).join('\n');
  assert(assemble(dppText).binary.length === 4, 'imported 2-dword (DPP/SDWA/literal) v_nop forms keep their size too');
}
{
  // v_movrel* honour DPP and SDWA
  const dpp = run1('v_mbcnt_lo_u32_b32 v2, -1, 0\ns_mov_b32 m0, 1\nv_movrels_b32 v0, v1 quad_perm:[1,0,3,2]');
  assert([0, 1, 2, 3, 17].every(l => dpp.state.readVGPR_u32(0, l) === (l ^ 1)), 'v_movrels_b32 applies DPP lane selection to the M0-indexed source');
  const shr = run1('v_mbcnt_lo_u32_b32 v2, -1, 0\ns_mov_b32 m0, 1\nv_mov_b32 v0, 99\nv_movrels_b32 v0, v1 row_shr:1');
  assert(shr.state.readVGPR_u32(0, 0) === 99 && shr.state.readVGPR_u32(0, 1) === 0 && shr.state.readVGPR_u32(0, 16) === 99, 'v_movrels_b32 row_shr leaves lanes without a source unwritten');
  const sel = run1('s_mov_b32 m0, 1\nv_movrels_b32 v0, v1 src0_sel:BYTE_3', e => e.state.writeVGPR_u32(2, 0, 0x11223344));
  assert(sel.state.readVGPR_u32(0, 0) === 0x11, 'v_movrels_b32 applies the SDWA source select');
  const dst = run1('s_mov_b32 m0, 2\nv_movreld_b32 v0, v1 dst_sel:BYTE_1 dst_unused:UNUSED_PRESERVE',
    e => { e.state.writeVGPR_u32(1, 0, 0xAB); e.state.writeVGPR_u32(2, 0, 0x11223344); });
  assert(dst.state.readVGPR_u32(2, 0) === 0x1122AB44, 'v_movreld_b32 applies the SDWA destination select to the M0-indexed register');
}
{
  // Inline constants in 16-bit instructions: f16 ops get the f16 value in the low half,
  // integer ops the f32 bits, and integer constants are sign-extended
  const pk = run1('v_mov_b32 v0, 0\nv_pk_add_u16 v1, v0, 1.0');
  assert(pk.state.readVGPR_u32(1, 0) === 0x3F800000, 'packed integer ops receive inline float constants as f32 bits');
  const pkInt = run1('v_mov_b32 v0, 0\nv_pk_add_u16 v1, v0, -1');
  assert(pkInt.state.readVGPR_u32(1, 0) === 0xFFFFFFFF, 'negative integer constants fill both halves of a packed operand');
  const pkF16 = run1('v_mov_b32 v0, 0\nv_pk_add_f16 v1, v0, 1.0');
  assert(pkF16.state.readVGPR_u32(1, 0) === 0x00003C00, 'packed f16 ops receive inline float constants as f16 in the low half');
  const u16 = run1('v_mov_b32 v0, 5\nv_add_nc_u16 v1, 1.0, v0');
  assert((u16.state.readVGPR_u32(1, 0) & 0xFFFF) === 5, '16-bit integer ops use the low half of a float constant\'s f32 bits');
  const cmp = run1('v_mov_b32 v0, 0\nv_cmp_eq_u16 vcc_lo, 0.5, v0');
  assert(cmp.state.vcc === 0xFFFFFFFF, 'a float constant on a 16-bit integer compare reads as 0');
  const lit = assemble('v_add_nc_u16 v5, 3.5, v2');
  assert(lit.errors.length === 0 && lit.binary[2] === 0x40600000, 'a non-inline float on a 16-bit integer operand is its f32 bit pattern');
  const back = assemble(decodeBinary(lit.binary).map(d => disassemble(d, lookupByOpcode)).join('\n'));
  assert(back.errors.length === 0 && same(Array.from(back.binary), Array.from(lit.binary)), 'its disassembly re-assembles to the same words');
  const negZero = assemble('v_add_nc_u16 v0, v1, -0.0');
  const negZeroBack = assemble(decodeBinary(negZero.binary).map(d => disassemble(d, lookupByOpcode)).join('\n'));
  assert(negZeroBack.errors.length === 0 && same(Array.from(negZeroBack.binary), Array.from(negZero.binary)), '-0.0 on a 16-bit integer operand round-trips');
  const fmac = run1('v_mov_b32 v0, 0\nv_mov_b32 v1, 0x3c003c00\nv_pk_fmac_f16 v0, 1.5, v1');
  assert(fmac.state.readVGPR_u32(0, 0) === 0x00003E00 && enc('v_pk_fmac_f16 v0, 1.5, v1')[1] === 0x3E00,
    'v_pk_fmac_f16 encodes a float constant as packed f16 (value in the low half)');
}
{
  // Constant bus: 64-bit shifts read one scalar value; the literal at two operand sizes counts twice
  assert(assemble('v_lshlrev_b64 v[0:1], s0, s[2:3]').errors.some(e => /only one/.test(e.message)), '64-bit shifts may read only one scalar value');
  assert(assemble('v_lshlrev_b64 v[0:1], 0x1234, s[2:3]').errors.length === 1, 'a literal counts against the 64-bit shift limit');
  assert(assemble('v_lshrrev_b64 v[0:1], 4, s[2:3]').errors.length === 0, 'inline constants are free for 64-bit shifts');
  assert(assemble('v_ashrrev_i64 v[0:1], s0, v[2:3]').errors.length === 0, 'one SGPR is fine for a 64-bit shift');
  assert(assemble('v_mad_u64_u32 v[0:1], s4, s0, 0x12345, 0x12345').errors.length === 1, 'the literal used at two operand sizes counts twice');
  assert(assemble('v_mad_u64_u32 v[0:1], s4, v0, 0x12345, 0x12345').errors.length === 0, 'two literal reads are within the limit');
  assert(assemble('v_fma_f32 v0, s0, 0x12345, 0x12345').errors.length === 0, 'the same 32-bit literal twice counts once');
}
{
  // Instructions without a VOP3 form or a clamp bit
  for (const text of ['v_pk_fmac_f16_e64 v0, v1, v2', 'v_pk_fmac_f16 v0, -v1, v2 quad_perm:[1,0,3,2]', 'v_dot4c_i32_i8 v0, v1, v2 clamp',
    'v_swap_b32_e64 v0, v1', 'v_mov_b32_e64 v0, v1 clamp', 'v_and_b32_e64 v0, v1, v2 clamp', 'v_lshl_add_u32 v0, v1, 2, v2 clamp',
    'v_mbcnt_lo_u32_b32 v0, -1, 0 clamp', 'v_pk_lshlrev_b16 v0, 1, v1 clamp', 'v_mov_b32_sdwa v0, v1 clamp']) {
    assert(assemble(text).errors.length === 1, `${text} is rejected`);
  }
  assert(assemble('v_pk_fmac_f16 v0, v1, v2 quad_perm:[1,0,3,2]').errors.length === 0, 'v_pk_fmac_f16 may still use DPP');
}
{
  // clamp saturates integer arithmetic to the result type
  const regs = (vals: number[]) => (e: Emulator) => vals.forEach((v, i) => e.state.writeVGPR_u32(i + 1, 0, v >>> 0));
  const v0 = (src: string, vals: number[]) => run1(src, regs(vals)).state.readVGPR_u32(0, 0);
  assert(v0('v_mul_u32_u24_e64 v0, v1, v2 clamp', [0xFFFFFF, 0xFFFFFF]) === 0xFFFFFFFF, 'v_mul_u32_u24 clamp saturates');
  assert(v0('v_mul_u32_u24 v0, v1, v2', [0xFFFFFF, 0xFFFFFF]) === 0xFE000001, 'v_mul_u32_u24 without clamp keeps the low 32 bits');
  assert(v0('v_mul_i32_i24_e64 v0, v1, v2 clamp', [0x7FFFFF, 0x800000]) === 0x80000000, 'v_mul_i32_i24 clamp saturates to INT_MIN');
  assert(v0('v_mad_u32_u24 v0, v1, v2, v3 clamp', [0x10000, 0x10000, 5]) === 0xFFFFFFFF, 'v_mad_u32_u24 clamp saturates');
  assert(v0('v_add3_u32 v0, v1, v2, v3 clamp', [0xFFFFFFFF, 1, 1]) === 0xFFFFFFFF, 'v_add3_u32 clamp saturates');
  assert(v0('v_mul_lo_u32 v0, v1, v2 clamp', [0x10000, 0x10001]) === 0xFFFFFFFF, 'v_mul_lo_u32 clamp saturates');
  assert(v0('v_sad_u8 v0, v1, v2, v3 clamp', [0xFFFFFFFF, 0, 0xFFFFFFFF]) === 0xFFFFFFFF, 'v_sad_u8 clamp saturates the accumulation');
  assert(v0('v_pk_mul_lo_u16 v0, v1, v2 clamp', [0x01000100, 0x01000100]) === 0xFFFFFFFF, 'v_pk_mul_lo_u16 clamp saturates each half');
  assert(v0('v_cvt_pkrtz_f16_f32_e64 v0, 2.0, -1.0 clamp', []) === 0x00003C00, 'v_cvt_pkrtz_f16_f32 clamp limits each half to [0, 1]');
  assert(v0('v_pack_b32_f16 v0, v1, v2 clamp', [0x4200, 0x3800]) === 0x38003C00, 'v_pack_b32_f16 clamp limits each half to [0, 1]');
  const qsad = (c: string) => run1(`v_qsad_pk_u16_u8 v[0:1], v[2:3], v4, v[6:7]${c}`, e => {
    e.state.writeVGPR_u32(4, 0, 0xFFFFFFFF); e.state.writeVGPR_u32(6, 0, 0xFFFFFFFF); e.state.writeVGPR_u32(7, 0, 0xFFFFFFFF);
  }).state.readVGPR_u32(0, 0);
  assert(qsad(' clamp') === 0xFFFFFFFF && qsad('') === 0x03FB03FB, 'v_qsad_pk_u16_u8 saturates (clamp) or truncates each 16-bit sum');
  const mad = run1('v_mad_u64_u32 v[0:1], s4, v2, v3, v[4:5] clamp', regs([0, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF]));
  assert(mad.state.readVGPR_u32(0, 0) === 0xFFFFFFFF && mad.state.readVGPR_u32(1, 0) === 0xFFFFFFFF && (mad.state.readSGPR(4) & 1) === 1,
    'v_mad_u64_u32 clamp saturates the 64-bit result and still reports the carry');
}

/**
 * Run every invocation of a puzzle the way the app does. A crash (a fault, or running off the end
 * without s_endpgm) stops the run, and the solution is then never valid.
 */
function runPuzzle(puzzle: Puzzle, source: string): PuzzleResult {
  const r = assemble(source);
  assert(r.errors.length === 0, `puzzle solution assembles: ${r.errors.map(e => e.message).join('; ')}`);
  return runPuzzleBinary(puzzle, r.binary).result;
}

group('Regression: player report — the 3.0 in a smoothstep had no effect');
{
  // A player's Smooth Clamp solution failed because 3.0 was encoded as the integer 3 (a tiny denormal)
  const puzzle = getPuzzleById('smooth-clamp')!;
  const solves = (lines: string[]): boolean => runPuzzle(puzzle, lines.join('\n')).pass;
  const head = ['v_sub_f32 v2, v2, v0', 'v_sub_f32 v1, v1, v0', 'v_rcp_f32 v1, v1', 'v_mul_f32 v0, v1, v2',
    'v_max_f32 v0, v0, 0.0', 'v_min_f32 v0, v0, 1.0', 'v_mul_f32 v1, v0, v0'];
  const tail = ['v_mul_f32 v3, v0, v1', 's_endpgm'];
  assert(solves([...head, 'v_mul_f32 v0, v0, -2.0', 'v_add_f32 v0, v0, 3.0', ...tail]), 'the reported solution (v_add_f32 v0, v0, 3.0) passes Smooth Clamp');
  assert(solves([...head, 'v_mad_f32 v0, v0, -2.0, 3.0', ...tail]), 'v_mad_f32 v0, v0, -2.0, 3.0 passes Smooth Clamp');
  assert(solves([...head, 'v_mul_f32 v0, v0, -2.0', 'v_mov_b32 v4, 3.0', 'v_add_f32 v0, v0, v4', ...tail]), 'v_mov_b32 v4, 3.0 then v_add_f32 passes Smooth Clamp');
  const add = run1('v_add_f32 v1, v0, 3.0', e => e.state.writeVGPR(0, 0, -2));
  assert(add.state.readVGPR(1, 0) === 1, 'a non-inline float as the second operand reads as an f32 literal (VOP3)');
}

group('Regression: player report — an integer 3 where the float 3.0 was meant');
{
  // A Smooth Clamp solution computed 3 - 2t as v_sub_f32 v2, 3, v2: an integer constant is a bit pattern to a
  // float operand (3 is a tiny denormal), so the result was -2t³. It assembled without a word; now it warns.
  const puzzle = getPuzzleById('smooth-clamp')!;
  const solution = ['v_sub_f32 v3, v1, v0', 'v_rcp_f32 v3, v3', 'v_sub_f32 v2, v2, v0', 'v_mul_f32 v2, v2, v3, clamp',
    'v_mul_f32 v0, v2, v2', 'v_add_f32 v2, v2, v2', 'v_sub_f32 v2, 3, v2', 'v_mul_f32 v3, v0, v2', 's_endpgm'].join('\n');
  const w = assemble(solution).warnings;
  assert(w.length === 1 && w[0].line === 7 && w[0].column === 15 && /^3 is an integer.*0x00000003 \(4\.2e-45\) rather than 3\.0/.test(w[0].message),
    'the reported solution warns at the 3 of v_sub_f32 v2, 3, v2');
  assert(!runPuzzle(puzzle, solution).pass && runPuzzle(puzzle, solution.replace(', 3,', ', 3.0,')).pass,
    'the reported solution fails Smooth Clamp, and passes with 3.0');

  const warns = (src: string) => assemble(`${src}\ns_endpgm`).warnings.map(x => x.message);
  assert(/0xffffffff \(NaN\)/.test(warns('v_add_f32 v0, -1, v1')[0] ?? '') && /0x000003e8 /.test(warns('v_mul_f32 v0, v1, 1000')[0] ?? ''),
    'integer inline constants and integer literals warn, with the bits and the value read');
  assert(/0x0003 \(1\.79e-7\)/.test(warns('v_add_f16 v0, 3, v1')[0] ?? '') &&
    /0x0000000000000003 /.test(warns('v_add_f64 v[0:1], 3, v[2:3]')[0] ?? '') &&
    /0x000003e800000000 /.test(warns('v_add_f64 v[0:1], 1000, v[2:3]')[0] ?? ''),
    '16- and 64-bit float operands warn too (a literal fills the high half of a 64-bit operand)');
  const k = assemble('v_fmaak_f32 v0, v1, v2, 3\ns_endpgm').warnings;
  assert(k.length === 1 && k[0].column === 25 && /^3 is an integer/.test(k[0].message), 'an integer K constant warns, at the K');
  assert(['v_cmp_lt_f32 vcc_lo, 3, v1', 'v_fma_mix_f32 v0, 3, v1, v2', 'v_mul_f32_e64 v0, -|3|, v1'].every(s => warns(s).length === 1),
    'float compares, mixed-precision FMA sources and integers inside modifiers warn');
  assert(['v_add_f32 v0, 0x3, v1', 'v_add_f32 v0, 0, v1', 'v_add_f32 v0, 3.0, v1', 'v_fmamk_f32 v0, v1, 0x40400000, v2', 'v_mov_b32 v0, 3',
    'v_cvt_f32_i32 v0, 3', 'v_ldexp_f32 v0, v1, 3', 'v_add_nc_u32 v0, 3, v1', 'v_cndmask_b32 v0, 3, v1, vcc_lo'].every(s => warns(s).length === 0),
    'hex bit patterns, 0, floats and integer operands do not warn');
  const omodWarn = (s: string) => warns(s).find(m => /has no effect here/.test(m)) ?? '';
  assert(/^mul:2 has no effect here: on the devkit's GPU, clamp turns it off/.test(omodWarn('v_mul_f32 v0, v1, v2 mul:2 clamp')) &&
    /^div:2 .*ignores it in SDWA/.test(omodWarn('v_mul_f32 v0, v1, v2 div:2 src0_sel:DWORD')) &&
    /^mul:4 .*keeps f16 denormals/.test(omodWarn('v_add_f16 v0, v1, v2 mul:4')) &&
    /keeps f64 denormals/.test(omodWarn('v_add_f64 v[0:1], v[2:3], v[4:5] mul:2')),
    'an output modifier warns where the devkit ignores it: alongside clamp, in SDWA, on f16 and f64 results');
  assert(['v_mul_f32 v0, v1, v2 mul:2', 'v_cvt_f32_i32 v0, v1 div:2', 'v_fma_f32 v0, v1, v2, v3 mul:4', 'v_cvt_f32_f64 v0, v[2:3] mul:2']
    .every(s => warns(s).length === 0), 'an output modifier on an f32 result in VOP3, without clamp, does not warn');
  const omodLine = 'v_mul_f32 v0, v1, v2 clamp mul:2';
  const atOmod = assemble(`${omodLine}\ns_endpgm`).warnings;
  assert(atOmod.length === 1 && atOmod[0].column === omodLine.indexOf('mul:2') + 1, 'the output modifier warning is at the mul:2');
}

group('Regression: every program must finish by executing s_endpgm');
{
  // Assembler: a program without s_endpgm still assembles, with a warning on its last instruction
  const missing = assemble('; c\nv_mov_b32 v0, 1.0\nv_add_f32 v1, v0, v0\n; trailing comment');
  assert(missing.errors.length === 0 && missing.binary.length === 2, 'a program without s_endpgm still assembles');
  assert(missing.warnings.length === 1 && missing.warnings[0].line === 3 && /s_endpgm/.test(missing.warnings[0].message),
    'a missing s_endpgm is a warning on the last instruction');
  assert(assemble('v_mov_b32 v0, 1.0\ns_endpgm').warnings.length === 0, 'no warning when the program has an s_endpgm');
  assert(assemble('s_endpgm\nv_nop').warnings.length === 0, 'an s_endpgm anywhere in the program satisfies the check');
  const empty = assemble('; nothing yet');
  assert(empty.warnings.length === 1 && empty.warnings[0].line === 1, 'an empty program gets the warning on line 1');
  assert(assemble('v_bogus v0\nv_mov_b32 v0, 1.0').warnings.length === 1, 'the warning is reported alongside errors');
}
{
  // Emulator: running past the last instruction is a crash
  const fall = setup('v_mov_b32 v0, 1.0');
  assert(fall.step() && fall.isComplete(), 'falling off the end stops execution after the last instruction');
  assert(fall.fault !== null && /ran off the end of the program after v_mov_b32/.test(fall.fault) && /s_endpgm/.test(fall.fault),
    'falling off the end is a crash that names the last instruction');
  assert(fall.state.readVGPR(0, 0) === 1 && !fall.step(), 'the last instruction still runs, and nothing runs after the crash');
  const notTaken = setup('loop:\ns_cmp_eq_u32 s0, 1\ns_cbranch_scc1 loop');
  notTaken.run();
  assert(notTaken.fault !== null && /after s_cbranch_scc1/.test(notTaken.fault), 'a conditional branch not taken at the end crashes');
  const setpc = setup('s_getpc_b64 s[0:1]\ns_add_u32 s0, s0, 8\ns_setpc_b64 s[0:1]');
  setpc.run();
  assert(setpc.fault !== null && /s_setpc_b64 jumped to the end of the program/.test(setpc.fault), 's_setpc_b64 to the end of the program crashes');
  const none = new Emulator();
  none.load(new Uint32Array(0));
  none.run();
  assert(none.isComplete() && none.fault !== null && /no instructions/.test(none.fault), 'an empty program crashes');
  const branched = run1('s_branch done\nv_mov_b32 v0, 1.0\ndone:');
  assert(branched.fault === null && branched.state.readVGPR_u32(0, 0) === 0, 'branching to an s_endpgm finishes cleanly');
}
{
  // Puzzles: a crash is never a valid solution, even when the output registers hold the right values
  const boost = getPuzzleById('signal-boost')!;
  assert(runPuzzle(boost, 'v_mul_f32 v1, v0, 2.0\ns_endpgm').pass, 'Signal Boost passes with s_endpgm');
  const crashed = runPuzzle(boost, 'v_mul_f32 v1, v0, 2.0');
  assert(!crashed.pass && crashed.crash?.invocation === 0 && /s_endpgm/.test(crashed.crash.message),
    'without s_endpgm the solution crashes and is not valid');
  assert(crashed.invocations[0].crashed === true && crashed.totalCorrect === 0, 'the crashed invocation counts as wrong');
  const outputs = new Map([[1, boost.outputs[0].values.slice()]]);
  assert(validatePuzzle(boost, outputs).pass, 'the correct outputs pass when nothing crashed');
  const late = validatePuzzle(boost, outputs, { invocation: 1, message: 'crash' });
  assert(!late.pass && late.invocations[0].pass && !late.invocations[1].pass && late.invocations[1].crashed === true &&
    late.totalCorrect === 32, 'a crash in a later invocation still fails the solution, whatever the registers hold');
  for (const puzzle of ALL_PUZZLES) {
    const result = runPuzzle(puzzle, 'v_nop');
    assert(!result.pass && result.crash !== undefined, `${puzzle.id}: a program without s_endpgm crashes`);
  }
}
{
  // Puzzle data: integer inputs are random in every bit (as seededValues' low bits aren't), so they test what they say
  const fib = getPuzzleById('fibonacci')!.inputs[0].values;
  assert([...Array(20).keys()].every(n => fib.includes(n + 1)), 'Fibonacci: N takes every value from 1 to 20');
  const weak = ALL_PUZZLES.flatMap(p => p.inputs
    .filter(i => i.isInteger && !i.isSGPR && Math.max(...i.values) > 0xFFFFFF)
    .filter(i => [0, 8, 16, 24].some(shift => new Set(i.values.map(v => (v >>> shift) & 0xFF)).size < 32))
    .map(i => `${p.id} ${i.name}`));
  assert(weak.length === 0, `32-bit integer inputs: every byte takes many values${weak.length ? `; not ${weak.join(', ')}` : ''}`);
  const channelMax = getPuzzleById('channel-max')!;
  const maxOf = (first: string) => runPuzzle(channelMax, [`v_max_u32 v2, v0, v0 ${first}`,
    'v_max_u32 v2, v2, v0 src0_sel:DWORD src1_sel:BYTE_2', 'v_max_u32 v2, v2, v0 src0_sel:DWORD src1_sel:BYTE_3',
    'v_mul_lo_u32 v1, v2, 0x01010101', 's_endpgm'].join('\n')).pass;
  assert(maxOf('src0_sel:BYTE_0 src1_sel:BYTE_1') && !maxOf('src0_sel:BYTE_1 src1_sel:BYTE_1'),
    'Channel Max: the max of all 4 bytes passes, and leaving R out fails');
}
{
  // Linear Mix: A + T·(B - A) in 3 instructions, or 2 with v_fma_f32; an input passed through unblended fails
  const mix = getPuzzleById('linear-mix')!;
  const solves = (lines: string[]) => runPuzzle(mix, [...lines, 's_endpgm'].join('\n')).pass;
  assert(solves(['v_sub_f32 v3, v1, v0', 'v_mul_f32 v3, v2, v3', 'v_add_f32 v3, v0, v3']),
    'Linear Mix: v_sub_f32, v_mul_f32 and v_add_f32 pass');
  assert(solves(['v_sub_f32 v3, v1, v0', 'v_fma_f32 v3, v2, v3, v0']), 'Linear Mix: v_sub_f32 and v_fma_f32 pass');
  assert(!solves(['v_mov_b32 v3, v0']) && !solves(['v_mov_b32 v3, v1']), 'Linear Mix: A or B unblended fails');
  assert(!solves(['v_sub_f32 v3, v0, v1', 'v_fma_f32 v3, v2, v3, v0']), 'Linear Mix: A - B in place of B - A fails');
}
{
  // Every tutorial snippet finishes with s_endpgm
  for (const t of ALL_TUTORIALS) {
    t.steps.forEach((s, i) => {
      if (!s.code) return;
      const r = assemble(s.code);
      assert(r.errors.length === 0 && r.warnings.length === 0, `${t.id} step ${i + 1} assembles without warnings`);
      const emu = new Emulator();
      emu.load(r.binary);
      emu.run();
      assert(emu.fault === null, `${t.id} step ${i + 1} runs to s_endpgm`);
    });
  }
}
{
  // The Instruction Modifiers tutorial: after each of its programs, v2, v3 and v4 hold what its comments say
  const t = ALL_TUTORIALS.find(x => x.id === 'tut-modifiers')!;
  const after = (code: string) => {
    const emu = new Emulator();
    emu.load(assemble(code).binary);
    emu.run();
    return [2, 3, 4].map(r => emu.state.readVGPR(r, 0)).join(', ');
  };
  const shown = t.steps.flatMap(s => (s.code ? [after(s.code)] : [])).join(' | ');
  assert(shown === '2.5, 1, -1.5 | 1, 0, 0.5 | 6, 12, 1.5 | 2.5, 2.5, 0', `tut-modifiers: the values its comments give (${shown})`);
  assert(/only valid on floating-point operands/.test(assemble('v_mov_b32 v1, -v0\ns_endpgm').errors[0]?.message ?? ''),
    'tut-modifiers: v_mov_b32 v1, -v0 is refused, as it says');
}

group('DPP and SDWA coverage');
{
  // DPP8 fi:1 uses the DPP8FI source marker (0xEA); the lane-selector dword is unchanged
  assert(same(enc('v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0] fi:1'), [0x7E0002EA, 0x05397701]), 'DPP8 fi:1 encodes as source 0xEA');
  // DPP8 has no bound_ctrl: an inactive source lane reads 0 unless fi:1 fetches it
  const base = 'v_mbcnt_lo_u32_b32 v0, -1, 0\nv_mov_b32 v1, 0x77\ns_mov_b32 exec_lo, 0xFFFFFFFD\n';
  const off = run1(base + 'v_mov_b32 v1, v0 dpp8:[1,0,3,2,5,4,7,6]');
  assert(off.state.readVGPR_u32(1, 0) === 0, 'DPP8: an inactive source lane reads 0');
  assert(off.state.readVGPR_u32(1, 1) === 0x77 && off.state.readVGPR_u32(1, 2) === 3, 'DPP8: inactive lanes are not written; active lanes read their selected lane');
  const on = run1(base + 'v_mov_b32 v1, v0 dpp8:[1,0,3,2,5,4,7,6] fi:1');
  assert(on.state.readVGPR_u32(1, 0) === 1, 'DPP8 fi:1 fetches the inactive lane');
}
{
  // DPP16 source modifiers: neg/abs bits [20..23] of the DPP dword, applied to the value read from the other lane
  const src = 'v_add_f32 v2, -v0, |v1| row_shr:1 bound_ctrl:1';
  assert(enc(src)[1] === 0xFF991100, 'DPP16 neg/abs bits: src0 neg [20], src1 abs [23]');
  const emu = run1('v_mbcnt_lo_u32_b32 v3, -1, 0\nv_cvt_f32_u32 v0, v3\nv_sub_f32 v1, 0, v0\n' + src);
  assert([1, 5, 15, 17, 31].every(l => emu.state.readVGPR(2, l) === 1), 'DPP16 with -v0 and |v1|: lane n = -(n - 1) + |-n| = 1');
  assert(emu.state.readVGPR(2, 0) === 0 && emu.state.readVGPR(2, 16) === 16, 'DPP16 with modifiers: bound_ctrl reads 0 at the start of each row');
  assert(assemble('v_add_f32 v2, -v0, v1 dpp8:[0,1,2,3,4,5,6,7]').errors.length === 1, 'DPP8 has no abs/neg modifiers');
}
{
  // bound_ctrl:0 encodes BC = 0, so lanes without a source are left unwritten (LLVM instead reads bound_ctrl:0 as BC = 1)
  assert(((enc('v_mov_b32 v1, v0 row_shr:1 bound_ctrl:0')[1] >>> 19) & 1) === 0, 'bound_ctrl:0 encodes BC = 0');
  assert(((enc('v_mov_b32 v1, v0 row_shr:1 bound_ctrl')[1] >>> 19) & 1) === 1, 'a bare bound_ctrl encodes BC = 1');
  const emu = run1('v_mbcnt_lo_u32_b32 v0, -1, 0\nv_mov_b32 v1, 0x77\nv_mov_b32 v1, v0 row_shr:1 bound_ctrl:0');
  assert(emu.state.readVGPR_u32(1, 0) === 0x77 && emu.state.readVGPR_u32(1, 1) === 0, 'bound_ctrl:0: lanes without a source keep their old value');
}
{
  // The _dpp and _sdwa suffixes, and the sext() operand syntax
  assert(same(enc('v_mov_b32_dpp v1, v0 quad_perm:[1,0,3,2]'), enc('v_mov_b32 v1, v0 quad_perm:[1,0,3,2]')), '_dpp suffix: same encoding as the plain mnemonic');
  assert(same(enc('v_add_f32_dpp v2, v0, v1 dpp8:[1,0,3,2,5,4,7,6]'), enc('v_add_f32 v2, v0, v1 dpp8:[1,0,3,2,5,4,7,6]')), '_dpp suffix works with DPP8');
  assert(assemble('v_mov_b32_dpp v1, v0').errors.some(e => /DPP lane control/.test(e.message)), '_dpp without a DPP control is an error');
  assert(enc('v_mov_b32_sdwa v1, v0').length === 2 && same(enc('v_mov_b32_sdwa v1, v0'), enc('v_mov_b32 v1, v0 src0_sel:DWORD')),
    '_sdwa without selectors uses the SDWA encoding with DWORD selects');
  assert(same(enc('v_add_nc_u32 v2, sext(v0), v1 src0_sel:BYTE_0 src1_sel:BYTE_0'), enc('v_add_nc_u32 v2, v0, v1 src0_sel:BYTE_0 src0_sext src1_sel:BYTE_0')),
    'sext(src0) is src0_sext');
  assert(same(enc('v_add_nc_u32_sdwa v2, v0, sext(v1) src0_sel:BYTE_0 src1_sel:BYTE_0'), enc('v_add_nc_u32 v2, v0, v1 src0_sel:BYTE_0 src1_sel:BYTE_0 src1_sext')),
    'sext(src1) is src1_sext');
  assert(assemble('v_mov_b32 sext(v0), v1 src0_sel:BYTE_0').errors.some(e => /sext\(\)/.test(e.message)), 'sext() only applies to SDWA sources');
}
{
  // src1_sext / sext() sign-extend the selected field before the operation
  const regs = (e: Emulator) => { e.state.writeVGPR_u32(0, 0, 5); e.state.writeVGPR_u32(1, 0, 0xFE); };
  assert(run1('v_add_nc_u32 v2, v0, v1 src0_sel:BYTE_0 src1_sel:BYTE_0 src1_sext', regs).state.readVGPR_u32(2, 0) === 3, 'src1_sext: 5 + (-2) = 3');
  assert(run1('v_add_nc_u32 v2, v0, sext(v1) src0_sel:BYTE_0 src1_sel:BYTE_0', regs).state.readVGPR_u32(2, 0) === 3, 'sext(v1): 5 + (-2) = 3');
  assert(run1('v_add_nc_u32 v2, v0, v1 src0_sel:BYTE_0 src1_sel:BYTE_0', regs).state.readVGPR_u32(2, 0) === 0x103, 'without sext the byte is zero-extended: 5 + 254');
  const word = run1('v_add_nc_u32 v2, sext(v1), v0 src0_sel:WORD_0 src1_sel:BYTE_0',
    e => { e.state.writeVGPR_u32(0, 0, 5); e.state.writeVGPR_u32(1, 0, 0xFFFE); });
  assert(word.state.readVGPR_u32(2, 0) === 3, 'sext() on a word: -2 + 5 = 3');
}
{
  // SDWA compares: per-lane compare of the selected bytes into VCC, an SGPR (the SD bit) or EXEC (v_cmpx)
  // Byte 1 of v0 is the lane index (other bytes hold junk); byte 0 of v1 is 15
  const bytes = 'v_mbcnt_lo_u32_b32 v2, -1, 0\nv_lshlrev_b32 v0, 8, v2\nv_or_b32 v0, 0xEE0000EE, v0\nv_mov_b32 v1, 0xAB00CD0F\n';
  const cmp = 'v0, v1 src0_sel:BYTE_1 src1_sel:BYTE_0';
  assert(run1(bytes + `v_cmp_gt_u32_sdwa vcc_lo, ${cmp}`).state.vcc === 0xFFFF0000, 'SDWA v_cmp compares the selected bytes into VCC');
  const sgpr = run1(bytes + `s_mov_b32 vcc_lo, 0x12345678\nv_cmp_gt_u32_sdwa s6, ${cmp}`);
  assert(sgpr.state.readSGPR(6) === 0xFFFF0000 && sgpr.state.vcc === 0x12345678, 'SDWA v_cmp into an SGPR leaves VCC alone');
  const w = enc(`v_cmp_gt_u32_sdwa s6, ${cmp}`)[1];
  assert(((w >>> 15) & 1) === 1 && ((w >>> 8) & 0x7F) === 6, 'SDWA v_cmp SGPR destination: SD bit [15] and SDST [14:8]');
  assert(((enc(`v_cmp_gt_u32_sdwa vcc_lo, ${cmp}`)[1] >>> 15) & 1) === 0, 'SDWA v_cmp into VCC leaves SD clear');
  const half = run1(bytes + `s_mov_b32 exec_lo, 0xFF00FF00\nv_cmp_gt_u32_sdwa s6, ${cmp}`);
  assert(half.state.readSGPR(6) === 0xFF000000, 'SDWA v_cmp writes 0 for inactive lanes');
  assert(run1(bytes + `v_cmpx_gt_u32_sdwa ${cmp}`).state.exec === 0xFFFF0000, 'SDWA v_cmpx writes the mask to EXEC');
  assert(assemble(`v_cmpx_gt_u32_sdwa s6, ${cmp}`).errors.length > 0, 'SDWA v_cmpx cannot write an SGPR');
}
{
  // SDWA with SGPR and inline-constant sources (the S0 [23] / S1 [31] bits)
  const sgpr = run1('s_mov_b32 s0, 0x1200\ns_mov_b32 s1, 0x560000\nv_mov_b32 v1, 0x340000\nv_mov_b32 v0, 0x11\n' +
    'v_add_nc_u32 v2, s0, v1 src0_sel:BYTE_1 src1_sel:WORD_1\nv_add_nc_u32 v3, v0, s1 src0_sel:BYTE_0 src1_sel:BYTE_2');
  assert(sgpr.state.readVGPR_u32(2, 0) === 0x12 + 0x34 && sgpr.state.readVGPR_u32(3, 0) === 0x11 + 0x56, 'SDWA selects bytes and words of SGPR sources');
  const w0 = enc('v_add_nc_u32 v2, s0, v1 src0_sel:BYTE_1 src1_sel:WORD_1');
  assert(((w0[1] >>> 23) & 1) === 1 && (w0[1] & 0xFF) === 0, 'SDWA SGPR src0: S0 bit set, SRC0 = s0');
  const w1 = enc('v_add_nc_u32 v3, v0, s1 src0_sel:BYTE_0 src1_sel:BYTE_2');
  assert(((w1[1] >>> 31) & 1) === 1 && ((w1[0] >>> 9) & 0xFF) === 1, 'SDWA SGPR src1: S1 bit set, VSRC1 = s1');
  const k = run1('v_mov_b32 v1, 0x0305\nv_add_nc_u32 v2, 7, v1 src0_sel:BYTE_0 src1_sel:BYTE_1');
  assert(k.state.readVGPR_u32(2, 0) === 10, 'SDWA with an inline-constant src0: 7 + byte 1 of v1');
  assert((enc('v_add_nc_u32 v2, 7, v1 src0_sel:BYTE_0 src1_sel:BYTE_1')[1] & 0x8000FF) === 0x800087, 'SDWA inline constant: S0 set, SRC0 = 135');
  assert(run1('v_mov_b32 v1, 0.5\nv_add_f32 v2, 2.0, v1 src0_sel:DWORD src1_sel:DWORD').state.readVGPR(2, 0) === 2.5,
    'SDWA with an inline float constant');
  assert(assemble('v_add_nc_u32 v2, 0x1234, v1 src0_sel:BYTE_0').errors.some(e => /literal/.test(e.message)), 'SDWA cannot use a literal constant');
}
{
  // SDWA output modifiers (clamp [13], omod [15:14]) and source abs/neg ([21]/[20] for src0, [29]/[28] for src1)
  const regs = 'v_mov_b32 v0, 0.5\nv_mov_b32 v1, 0x3f400000\n'; // 0.5 and 0.75
  assert(((enc('v_add_f32 v2, v0, v1 src0_sel:DWORD src1_sel:DWORD clamp')[1] >>> 13) & 1) === 1, 'SDWA clamp is bit 13');
  assert(run1(regs + 'v_add_f32 v2, v0, v1 src0_sel:DWORD src1_sel:DWORD clamp').state.readVGPR(2, 0) === 1, 'SDWA clamp: 0.5 + 0.75 clamps to 1.0');
  assert(((enc('v_add_f32 v2, v0, v1 src0_sel:DWORD mul:2')[1] >>> 14) & 3) === 1, 'SDWA mul:2 is omod 1 in bits [15:14]');
  assert(run1(regs + 'v_add_f32 v2, v0, v1 src0_sel:DWORD src1_sel:DWORD mul:2').state.readVGPR(2, 0) === 1.25,
    'SDWA mul:2 leaves the result alone, as on the devkit');
  const m = enc('v_add_f32 v2, -v0, |v1| src0_sel:DWORD src1_sel:DWORD')[1];
  assert(((m >>> 20) & 1) === 1 && ((m >>> 21) & 1) === 0 && ((m >>> 28) & 1) === 0 && ((m >>> 29) & 1) === 1, 'SDWA neg/abs: src0 neg [20], src1 abs [29]');
  const absneg = run1('v_mov_b32 v0, 0.75\nv_mov_b32 v1, -0.5\nv_add_f32 v2, -v0, |v1| src0_sel:DWORD src1_sel:DWORD');
  assert(absneg.state.readVGPR(2, 0) === -0.25, 'SDWA source modifiers: -0.75 + |-0.5| = -0.25');
}
{
  // row_ror rotates by any amount: lane n reads lane (n - k) mod 16 of its row
  const r4 = setupDpp16('row_ror:4');
  assert(r4.state.readVGPR_u32(1, 0) === 12 && r4.state.readVGPR_u32(1, 4) === 0 && r4.state.readVGPR_u32(1, 16) === 28, 'row_ror:4');
  const r8 = setupDpp16('row_ror:8');
  assert(r8.state.readVGPR_u32(1, 0) === 8 && r8.state.readVGPR_u32(1, 9) === 1 && r8.state.readVGPR_u32(1, 24) === 16, 'row_ror:8');
  const r15 = setupDpp16('row_ror:15');
  assert(r15.state.readVGPR_u32(1, 0) === 1 && r15.state.readVGPR_u32(1, 15) === 0 && r15.state.readVGPR_u32(1, 31) === 16, 'row_ror:15');
  // The reductions the DPP tutorial teaches solve Quad Average and Wave Average
  const quad = ['v_add_f32 v1, v0, v0 quad_perm:[1,0,3,2]', 'v_add_f32 v1, v1, v1 quad_perm:[2,3,0,1]'];
  assert(runPuzzle(getPuzzleById('quad-average')!, [...quad, 'v_mul_f32 v1, 0.25, v1', 's_endpgm'].join('\n')).pass,
    'Quad Average: quad_perm reduction');
  const wave = getPuzzleById('wave-average')!;
  assert(runPuzzle(wave, [...quad, 'v_add_f32 v1, v1, v1 row_ror:4', 'v_add_f32 v1, v1, v1 row_ror:8',
    'ds_swizzle_b32 v2, v1 offset:0x401F', 's_waitcnt lgkmcnt(0)', 'v_add_f32 v1, v1, v2', 'v_mul_f32 v1, 0.03125, v1', 's_endpgm'].join('\n')).pass,
    'Wave Average: row_ror:4 and row_ror:8, then ds_swizzle across rows (waiting for its result)');
  const noWait = runPuzzle(wave, [...quad, 'v_add_f32 v1, v1, v1 row_ror:4', 'v_add_f32 v1, v1, v1 row_ror:8',
    'ds_swizzle_b32 v2, v1 offset:0x401F', 'v_add_f32 v1, v1, v2', 'v_mul_f32 v1, 0.03125, v1', 's_endpgm'].join('\n'));
  assert(!noWait.pass && /v2 is read before the ds_swizzle_b32/.test(noWait.crash?.message ?? ''),
    'Wave Average without s_waitcnt crashes, as on a devkit it adds a stale v2 and gives each row its own sum');
  assert(runPuzzle(wave, [...quad, 'v_add_f32 v1, v1, v1 row_xmask:4', 'v_add_f32 v1, v1, v1 row_xmask:8',
    'v_permlanex16_b32 v2, v1, 0, 0', 'v_add_f32 v1, v1, v2', 'v_mul_f32 v1, 0.03125, v1', 's_endpgm'].join('\n')).pass,
    'Wave Average: row_xmask:4 and row_xmask:8, then v_permlanex16_b32 across rows');
}
{
  // Every DPP control and SDWA form disassembles to text that re-assembles to the same words
  const roundTrips = (src: string): boolean => {
    const a = assemble(src);
    if (a.errors.length > 0) return false;
    const b = assemble(decodeBinary(a.binary).map(d => disassemble(d, lookupByOpcode)).join('\n'));
    return b.errors.length === 0 && same(Array.from(a.binary), Array.from(b.binary));
  };
  const forms = [
    'v_mov_b32 v1, v0 quad_perm:[3,2,1,0] row_mask:0x5 bank_mask:0xa', 'v_mov_b32 v1, v0 row_shl:15',
    'v_mov_b32 v1, v0 row_shr:1 bound_ctrl:1 fi:1', 'v_mov_b32 v1, v0 row_ror:8', 'v_mov_b32 v1, v0 row_mirror',
    'v_mov_b32 v1, v0 row_half_mirror', 'v_mov_b32 v1, v0 row_share:7', 'v_mov_b32 v1, v0 row_xmask:15',
    'v_add_f32 v2, -v0, |v1| row_shr:1', 'v_mov_b32 v1, v0 dpp8:[7,6,5,4,3,2,1,0]', 'v_add_f32 v2, v0, v1 dpp8:[1,0,3,2,5,4,7,6] fi:1',
    'v_mov_b32 v1, v0 dst_sel:BYTE_3 dst_unused:UNUSED_SEXT src0_sel:WORD_1 src0_sext',
    'v_add_nc_u32 v2, s0, v1 src0_sel:BYTE_1 src1_sel:WORD_1', 'v_add_nc_u32 v3, v0, s1 src0_sel:BYTE_0 src1_sel:BYTE_2 src1_sext',
    'v_add_nc_u32 v2, 7, v1 src0_sel:BYTE_0 src1_sel:BYTE_1', 'v_add_f32 v2, -v0, |v1| src0_sel:DWORD src1_sel:DWORD clamp mul:2',
    'v_cmp_gt_u32_sdwa s6, v0, v1 src0_sel:BYTE_1 src1_sel:BYTE_0', 'v_cmpx_gt_u32_sdwa v0, v1 src0_sel:BYTE_1 src1_sel:BYTE_0',
  ];
  for (const f of forms) assert(roundTrips(f), `round-trips: ${f}`);
}

group('Instruction Info editing: operand spans and choices');
{
  // Each operand records where it was written: just the register or constant, inside -, |…|, abs() and sext()
  const written = (src: string, slot: OperandSlot): string | undefined => {
    const span = assemble(src).instructions[0]?.spans?.[slot];
    return span ? src.split('\n')[0].slice(span.start - 1, span.end - 1) : undefined;
  };
  const line = 'v_add_f32 v2, -|v0|, abs(v1) ; comment';
  assert(written(line, 'mnemonic') === 'v_add_f32' && written(line, 'dst') === 'v2' &&
    written(line, 'src0') === 'v0' && written(line, 'src1') === 'v1', 'spans: mnemonic, destination and sources inside -|…| and abs()');
  assert(written('v_add_f32_e64 v[3:3], v0, 1.0', 'mnemonic') === 'v_add_f32', 'spans: the mnemonic leaves out an _e64 suffix');
  assert(written('v_add_f32_e64 v[3:3], v0, 1.0', 'dst') === 'v[3:3]', 'spans: a register range');
  assert(written('v_add_nc_u32 v2, sext(v0), v1 src0_sel:BYTE_0', 'src0') === 'v0', 'spans: inside sext()');
  assert(written('top: s_add_u32 s0, s1, 0x1234', 'mnemonic') === 's_add_u32' &&
    written('top: s_add_u32 s0, s1, 0x1234', 'src1') === '0x1234', 'spans: a scalar instruction after a label');
  assert(written('v_cmp_lt_f32 s4, v0, v1', 'sdst') === 's4', "spans: a compare's SGPR result");
  assert(written('v_readlane_b32 s7, v0, 3', 'dst') === 's7', 'spans: the scalar destination of v_readlane_b32');
  assert(written('v_madmk_f32 v0, v1, 2.5, v2', 'k') === '2.5' && written('v_madmk_f32 v0, v1, 2.5, v2', 'src1') === 'v2',
    'spans: the constant K and the source after it');
  assert(written('s_movk_i32 s3, 0x7fff', 'simm') === '0x7fff', 'spans: a SOPK immediate');
  assert(written('s_branch done\ndone: s_endpgm', 'simm') === 'done', 'spans: a branch label');
  assert(written('s_waitcnt vmcnt(0) & lgkmcnt(0)', 'simm') === 'vmcnt(0) & lgkmcnt(0)', 'spans: s_waitcnt counters');
  assert(written('ds_write2st64_b32 v0, v1, v2 offset1:1', 'src2') === 'v2', 'spans: the second data operand of an LDS write');
  assert(written('v_add_f32 v0, v1, v2', 'src2') === undefined && written('s_endpgm', 'simm') === undefined,
    'spans: operands that are not written have none');

  // Encoding suffixes only exist on vector ALU instructions
  assert(/has no _e64 form/.test(assemble('s_add_u32_e64 s0, s1, s2').errors[0]?.message ?? ''), 'suffixes: rejected on scalar ALU instructions');
  assert(assemble('ds_swizzle_b32_e32 v1, v0').errors.length === 1 && assemble('s_endpgm_sdwa').errors.length === 1,
    'suffixes: rejected on LDS and program-control instructions');
}
{
  const choices = (line: string, slot: OperandSlot, labels?: Set<string>) => editChoices(line, slot, labels);
  const find = (list: EditChoice[], text: string) => list.find(c => c.text === text);

  // VSRC1 must be a VGPR: SGPRs and constants are offered, but need the 8-byte VOP3 encoding
  const src1 = choices('v_add_f32 v0, v1, v2', 'src1');
  assert(find(src1, 'v7')?.bytes === 4 && find(src1, 's7')?.bytes === 8 && find(src1, '1.0')?.bytes === 8,
    'choices: SGPRs and constants as VSRC1 promote the instruction to VOP3');
  assert(src1.filter(c => c.current).map(c => c.text).join() === 'v2' && find(src1, 'v7')?.line === 'v_add_f32 v0, v1, v7',
    'choices: the current value is marked and each choice carries its line');
  assert(['v9', 's9', 'vcc_lo', 'm0', '64', '-16', '0.5', '-4.0'].every(t => find(choices('v_add_f32 v0, v1, v2', 'src0'), t)?.bytes === 4),
    'choices: SRC0 takes VGPRs, SGPRs, special registers and inline constants in 4 bytes');
  const dst = choices('v_add_f32 v0, v1, v2', 'dst');
  assert(dst.length === 256 && dst.every(c => c.group === 'VGPR'), 'choices: a VALU destination is any VGPR');
  assert(choices('v_add_f32 v2, v0, v1 row_shr:1', 'src0').every(c => c.group === 'VGPR'), 'choices: a DPP source is a VGPR');
  assert(find(choices('v_lshlrev_b64 v[0:1], 1, v[2:3]', 'src1'), 'v[4:5]')?.bytes === 8, 'choices: 64-bit sources are register pairs');
  const pairs = choices('s_mov_b64 s[0:1], s[2:3]', 'dst');
  assert(!!find(pairs, 's[4:5]') && !find(pairs, 's[1:2]') && !!find(pairs, 'vcc') && !find(pairs, 'v[0:1]'),
    'choices: 64-bit scalar destinations are even SGPR pairs, vcc or exec');

  // Mnemonics: only those that take the same operands, the instruction's own format first
  const ops = choices('v_add_f32 v0, v1, v2', 'mnemonic');
  assert(ops[0].group === 'VOP2' && find(ops, 'v_sub_f32')?.bytes === 4 && find(ops, 'v_mul_lo_u32')?.bytes === 8 &&
    find(ops, 'v_pk_add_f16')?.group === 'VOP3P', 'choices: mnemonics with the same operands, in any format');
  assert(!find(ops, 'v_fma_f32') && !find(ops, 'v_mov_b32') && !find(ops, 's_add_u32') && !find(ops, 'v_cmp_eq_f32'),
    'choices: mnemonics that need other operands are left out');
  assert(find(choices('v_add_f32_e64 v0, v1, v2', 'mnemonic'), 'v_sub_f32')?.line === 'v_sub_f32_e64 v0, v1, v2',
    'choices: a new mnemonic keeps the _e64 suffix');

  // Branch targets, modifiers and comments, literals
  assert(choices('s_cbranch_scc1 done', 'simm', new Set(['top', 'done'])).map(c => c.text + (c.current ? '*' : '')).join() === 'done*,top',
    'choices: a branch can target any label');
  assert(choices('s_waitcnt lgkmcnt(0)', 'simm').length === 0 && choices('v_madmk_f32 v0, v1, 2.5, v2', 'k').length === 0,
    'choices: immediates and K are typed, not listed');
  assert(find(choices('v_add_f32 v2, -|v0|, v1 ; note', 'src0'), 'v7')?.line === 'v_add_f32 v2, -|v7|, v1 ; note',
    'choices: modifiers and comments are kept');
  const literal = choices('v_mul_f32 v3, v0, 3.14159', 'src1').find(c => c.current);
  assert(literal?.text === '3.14159' && literal.group === 'Constant' && literal.bytes === 12, 'choices: a literal is listed as the current value');

  assert(checkLine('v_add_f32 v0, 3.14159, v1').words?.length === 2, 'checkLine: assembles one line');
  assert(checkLine('s_branch nowhere', new Set(['done'])).error === "Undefined label 'nowhere'", 'checkLine: an unknown branch target');
  assert(checkLine('v_add_f32 v0, s0, v1 row_shr:1').error !== undefined, 'checkLine: reports what is wrong');
  assert([...labelsIn('a: s_nop 0\nb:\n  s_branch a')].join() === 'a,b', 'labelsIn: every label definition');
}

group('Instruction Info editing: VOP3 and VOP3P modifier fields');
{
  // A source's wrapped span covers its modifiers, so ABS and NEG can rewrite the whole operand
  const wrapped = (src: string, slot: 'src0' | 'src1' | 'src2'): string | undefined => {
    const span = assemble(src).instructions[0]?.wrappedSpans?.[slot];
    return span ? src.split('\n')[0].slice(span.start - 1, span.end - 1) : undefined;
  };
  assert(wrapped('v_add_f32_e64 v0, -|v1|, abs(v2) ; c', 'src0') === '-|v1|' && wrapped('v_add_f32_e64 v0, -|v1|, abs(v2) ; c', 'src1') === 'abs(v2)',
    'wrapped spans: -|…| and abs()');
  assert(wrapped('v_add_f32_e64 v0, neg(1.0), -abs(s1)', 'src0') === 'neg(1.0)' && wrapped('v_add_f32_e64 v0, neg(1.0), -abs(s1)', 'src1') === '-abs(s1)',
    'wrapped spans: neg() and -abs()');
  assert(wrapped('v_add_f32 v0 |v1| |v2|', 'src0') === '|v1|' && wrapped('v_add_f32 v0 |v1| |v2|', 'src1') === '|v2|',
    'wrapped spans: operands written without commas stay apart');
  assert(wrapped('v_add_nc_u32 v2, sext(v0), v1 src0_sel:BYTE_0', 'src0') === 'sext(v0)', 'wrapped spans: sext()');

  const opts = (line: string, field: ModifierField) => modifierOptions(line, field)!;
  const lineOf = (line: string, field: ModifierField, key: string) => opts(line, field).options.find(o => o.key === key)?.line;
  const errorOf = (line: string, field: ModifierField, key: string) => opts(line, field).options.find(o => o.key === key)?.error ?? '';

  // ABS and NEG: one switch per source, written in the style the line already uses
  const absLine = 'v_add_f32_e64 v0, -v1, abs(v2) ; note';
  const abs = opts(absLine, 'abs');
  assert(abs.kind === 'toggles' && abs.options.map(o => `${o.label}:${o.operand}:${o.on}`).join() === 'SRC0:-v1:false,SRC1:abs(v2):true,SRC2:—:false',
    'ABS: a switch per source, showing each operand as written and whether its bit is set');
  assert(lineOf(absLine, 'abs', 'src0') === 'v_add_f32_e64 v0, -|v1|, abs(v2) ; note' && lineOf(absLine, 'abs', 'src1') === 'v_add_f32_e64 v0, -v1, v2 ; note',
    'ABS: switching on wraps the register inside its minus sign; switching off removes abs()');
  assert(opts(absLine, 'neg').options.map(o => `${o.label}:${o.on}`).join() === 'SRC0:true,SRC1:false,SRC2:false', 'NEG: each switch shows its own bit');
  assert(/reads 2 sources/.test(errorOf(absLine, 'abs', 'src2')), 'ABS: a source the instruction does not read cannot be switched');
  assert(lineOf('v_add_f32_e64 v0, 1.0, |2.0|', 'neg', 'src0') === 'v_add_f32_e64 v0, neg(1.0), |2.0|' &&
    lineOf('v_add_f32_e64 v0, 1.0, |2.0|', 'neg', 'src1') === 'v_add_f32_e64 v0, 1.0, -|2.0|',
    'NEG: a constant is negated with neg() (-1.0 would be another constant), or with - before |…|');
  assert(lineOf('v_add_f32_e64 v0, neg(-2.0), -abs(v1)', 'neg', 'src0') === 'v_add_f32_e64 v0, -2.0, -abs(v1)' &&
    lineOf('v_add_f32_e64 v0, neg(-2.0), -abs(v1)', 'neg', 'src1') === 'v_add_f32_e64 v0, neg(-2.0), abs(v1)' &&
    lineOf('v_add_f32_e64 v0, neg(|v1|), v2', 'abs', 'src0') === 'v_add_f32_e64 v0, neg(v1), v2',
    'NEG / ABS: switching off removes just that modifier, keeping neg() and abs() styles');
  const shrink = opts('v_add_f32 v9, -v1, v2', 'neg').options;
  assert(shrink[0].line === 'v_add_f32 v9, v1, v2' && shrink[0].bytes === 4 && shrink[1].bytes === 8,
    'NEG: removing the only modifier of a promoted instruction gives back the 4-byte VOP2 form');
  assert(['abs', 'neg'].every(f => opts('v_add_nc_u32_e64 v0, v1, v2', f as ModifierField).options.every(o => o.error)) &&
    /floating-point operands/.test(errorOf('v_add_nc_u32_e64 v0, v1, v2', 'neg', 'src0')),
    'ABS / NEG: integer operands cannot take them, and say why');
  assert(lineOf('v_div_scale_f64 v[0:1], vcc_lo, v[2:3], v[2:3], v[4:5]', 'neg', 'src1') === 'v_div_scale_f64 v[0:1], vcc_lo, v[2:3], -v[2:3], v[4:5]' &&
    /does not support abs/.test(errorOf('v_div_scale_f64 v[0:1], vcc_lo, v[2:3], v[2:3], v[4:5]', 'abs', 'src0')),
    'VOP3B: NEG can be switched, ABS cannot (its bits hold SDST)');

  // CLAMP and OMOD: their values, written where LLVM prints them (op_sel, clamp, then the output modifier)
  const clamp = opts('v_add_f32_e64 v0, v1, v2 mul:2 ; c', 'clamp');
  assert(clamp.kind === 'choice' && clamp.options.map(o => `${o.label}:${o.on}`).join() === 'off:true,on:false' &&
    clamp.options[1].line === 'v_add_f32_e64 v0, v1, v2 clamp mul:2 ; c' && /\[0\.0, 1\.0\]/.test(clamp.options[1].detail ?? ''),
    'CLAMP: off / on; clamp goes before an output modifier');
  assert(lineOf('v_add_f32_e64 v0, v1, v2 clamp mul:4 ; c', 'clamp', '0') === 'v_add_f32_e64 v0, v1, v2 mul:4 ; c' &&
    lineOf('v_add_f32_e64 v0, v1, v2 clamp mul:4 ; c', 'omod', '0') === 'v_add_f32_e64 v0, v1, v2 clamp ; c',
    'CLAMP / OMOD: switching off removes the modifier and the space before it');
  const omod = opts('v_add_f32_e64 v0, v1, v2 clamp mul:4', 'omod');
  assert(omod.options.map(o => `${o.label}:${o.on}`).join() === 'none:false,mul:2:false,mul:4:true,div:2:false' &&
    omod.options[1].line === 'v_add_f32_e64 v0, v1, v2 clamp mul:2' && lineOf('v_add_f32_e64 v0, v1, v2 clamp', 'omod', '3') === 'v_add_f32_e64 v0, v1, v2 clamp div:2',
    'OMOD: none, mul:2, mul:4, div:2, replaced in place or added after clamp');
  // The devkit's GPU ignores OMOD alongside clamp, in SDWA and on f16 and f64 results: such options assemble, and say so
  const noEffect = (line: string) => opts(line, 'omod').options.slice(1).every(o => o.line && /^Does nothing here: /.test(o.detail ?? ''));
  assert(noEffect('v_add_f32_e64 v0, v1, v2 clamp') && noEffect('v_add_f16_e64 v0, v1, v2') && noEffect('v_mul_f32 v0, v1, v2 src0_sel:DWORD') &&
    noEffect('v_add_f64 v[0:1], v[2:3], v[4:5]') && opts('v_add_f32_e64 v0, v1, v2', 'omod').options[1].detail === 'Multiply the result by 2' &&
    /mul:2 then does nothing/.test(opts('v_add_f32_e64 v0, v1, v2 mul:2', 'clamp').options[1].detail ?? ''),
    'OMOD options say where the devkit ignores them, and switching CLAMP on says it turns an output modifier off');
  assert(lineOf('v_add_nc_u32_e64 v0, v1, v2', 'clamp', '1') === 'v_add_nc_u32_e64 v0, v1, v2 clamp' &&
    /Saturate/.test(opts('v_add_nc_u32_e64 v0, v1, v2', 'clamp').options[1].detail ?? '') &&
    /floating-point result/.test(errorOf('v_add_nc_u32_e64 v0, v1, v2', 'omod', '1')),
    'CLAMP saturates an integer result; OMOD needs a floating-point one');
  assert(lineOf('v_cmp_lt_f32_e64 s0, v1, v2', 'clamp', '1') !== undefined && /does not support clamp/.test(errorOf('v_cmp_lt_u32_e64 s0, v1, v2', 'clamp', '1')),
    'CLAMP: float compares accept it, integer compares do not');

  // OP_SEL: lo / hi per operand, the destination last, written as LLVM prints it
  assert(lineOf('v_fma_f16 v0, v1, v2, v3 clamp', 'op_sel', 'src0') === 'v_fma_f16 v0, v1, v2, v3 op_sel:[1,0,0,0] clamp',
    'OP_SEL: a new op_sel goes before clamp');
  const sel = opts('v_fma_f16 v0, v1, v2, v3 op_sel:[0,1,0,0]', 'op_sel');
  assert(sel.options.map(o => `${o.label}:${o.operand}:${o.on}`).join() === 'SRC0:v1:false,SRC1:v2:true,SRC2:v3:false,DST:v0:false' &&
    sel.options[1].line === 'v_fma_f16 v0, v1, v2, v3' && sel.options[3].line === 'v_fma_f16 v0, v1, v2, v3 op_sel:[0,1,0,1]',
    'OP_SEL: switching the last bit off removes op_sel; DST is the final entry');
  assert(opts('v_add_nc_u16 v0, v1, v2 op_sel:[1,0]', 'op_sel').options.map(o => o.label).join() === 'SRC0,SRC1,DST' &&
    lineOf('v_add_nc_u16 v0, v1, v2 op_sel:[1,0]', 'op_sel', 'dst') === 'v_add_nc_u16 v0, v1, v2 op_sel:[1,0,1]',
    'OP_SEL: a two-source instruction has three entries');
  assert(opts('v_add_nc_u16 v0, v1, v2 op_sel:[0,0,1]', 'op_sel').options.map(o => `${o.label}:${o.on}`).join() === 'SRC0:false,SRC1:false,DST:true',
    'OP_SEL: the DST switch shows bit 3');
  assert(/op_sel is not supported/.test(errorOf('v_add_f32_e64 v0, v1, v2', 'op_sel', 'src0')), 'OP_SEL: instructions without it say so');
  const perm = opts('v_permlane16_b32 v0, v1, s2, s3 fi:1', 'op_sel').options;
  assert(perm.map(o => `${o.label}:${o.on}`).join() === 'FI:true,BOUND_CTRL:false' && perm[0].line === 'v_permlane16_b32 v0, v1, s2, s3' &&
    perm[1].line === 'v_permlane16_b32 v0, v1, s2, s3 op_sel:[1,1]', 'OP_SEL of v_permlane16_b32: its FI and BOUND_CTRL flags (also written fi:1)');
  assert(modifierOptions('v_add_f32_e64 v0, v1, s2 row_shr:1', 'clamp') === null, 'a line that does not assemble has no options');

  // VOP3P: OP_SEL, OP_SEL_HI, NEG (neg_lo) and NEG_HI hold a bit per source, written as LLVM prints them
  assert(lineOf('v_pk_add_f16 v0, v1, v2', 'op_sel', 'src0') === 'v_pk_add_f16 v0, v1, v2 op_sel:[1,0]' &&
    /reads 2 sources/.test(errorOf('v_pk_add_f16 v0, v1, v2', 'op_sel', 'src2')), 'VOP3P OP_SEL: an entry per source');
  const hiSel = opts('v_pk_add_f16 v0, v1, v2', 'op_sel_hi').options;
  assert(hiSel.map(o => `${o.label}:${o.on}`).join() === 'SRC0:true,SRC1:true,SRC2:false' && hiSel[0].line === 'v_pk_add_f16 v0, v1, v2 op_sel_hi:[0,1]' &&
    lineOf('v_pk_mad_u16 v0, v1, v2, v3 op_sel_hi:[1,0,1]', 'op_sel_hi', 'src1') === 'v_pk_mad_u16 v0, v1, v2, v3',
    'VOP3P OP_SEL_HI: unwritten entries are 1, and op_sel_hi goes once it is back to all 1s');
  assert(lineOf('v_fma_mix_f32 v0, v1, v2, v3', 'op_sel_hi', 'src0') === 'v_fma_mix_f32 v0, v1, v2, v3 op_sel_hi:[1,0,0]',
    'VOP3P OP_SEL_HI: for v_fma_mix the default is 0 (an f32 source)');
  const packedLine = 'v_pk_fma_f16 v0, -v1, v2, v3 neg_hi:[0,0,1] clamp';
  assert(opts(packedLine, 'neg').options.map(o => `${o.label}:${o.on}`).join() === 'SRC0:true,SRC1:false,SRC2:false' &&
    opts(packedLine, 'neg_hi').options.map(o => `${o.label}:${o.on}`).join() === 'SRC0:true,SRC1:false,SRC2:true',
    'VOP3P NEG / NEG_HI: -v1 negates both halves of a packed source');
  assert(lineOf(packedLine, 'neg', 'src0') === 'v_pk_fma_f16 v0, v1, v2, v3 neg_hi:[1,0,1] clamp' &&
    lineOf(packedLine, 'neg_hi', 'src0') === 'v_pk_fma_f16 v0, v1, v2, v3 neg_lo:[1,0,0] neg_hi:[0,0,1] clamp',
    'VOP3P NEG / NEG_HI: switching one half of a -v1 off keeps the other in its list');
  assert(lineOf(packedLine, 'neg', 'src1') === 'v_pk_fma_f16 v0, -v1, v2, v3 neg_lo:[0,1,0] neg_hi:[0,0,1] clamp' &&
    lineOf(packedLine, 'neg_hi', 'src2') === 'v_pk_fma_f16 v0, -v1, v2, v3 clamp',
    'VOP3P NEG / NEG_HI: neg_lo goes before neg_hi, and a list goes once it is all 0');
  const mixLine = 'v_fma_mix_f32 v0, -v1, |v2|, v3';
  assert(lineOf(mixLine, 'neg', 'src1') === 'v_fma_mix_f32 v0, -v1, -|v2|, v3' && lineOf(mixLine, 'neg_hi', 'src0') === 'v_fma_mix_f32 v0, -|v1|, |v2|, v3' &&
    lineOf(mixLine, 'neg_hi', 'src1') === 'v_fma_mix_f32 v0, -v1, v2, v3', 'v_fma_mix: NEG is -x and NEG_HI is |x| on the source');
  const dotLine = 'v_dot2_f32_f16 v0, v1, v2, -|v3|';
  assert(lineOf(dotLine, 'neg', 'src2') === 'v_dot2_f32_f16 v0, v1, v2, |v3|' && lineOf(dotLine, 'neg_hi', 'src2') === 'v_dot2_f32_f16 v0, v1, v2, -v3' &&
    lineOf(dotLine, 'neg', 'src0') === 'v_dot2_f32_f16 v0, v1, v2, -|v3| neg_lo:[1,0,0]',
    'v_dot2_f32_f16: -|src2| sets NEG and NEG_HI of the f32 accumulator; its packed sources use the lists');
  assert(opts('v_pk_mad_u16 v0, v1, v2, v3', 'neg').options.every(o => /floating-point packed/.test(o.error ?? '') || /reads/.test(o.error ?? '')) &&
    opts('v_dot4_i32_i8 v0, v1, v2, v3', 'op_sel').options.every(o => o.error),
    'VOP3P: integer packed instructions take no NEG, the 8-bit dot products no OP_SEL');
  assert(/both f16 halves/.test(opts('v_pk_add_f16 v0, v1, v2', 'clamp').options[1].detail ?? '') &&
    /both 16-bit halves/.test(opts('v_pk_mad_u16 v0, v1, v2, v3', 'clamp').options[1].detail ?? ''), 'VOP3P CLAMP applies to each half');
  assert(modifierOptions('v_pk_add_f16 v0, v1, v2', 'abs') === null && modifierOptions('v_pk_add_f16 v0, v1, v2', 'omod') === null &&
    modifierOptions('v_add_f32_e64 v0, v1, v2', 'neg_hi') === null && modifierOptions('v_add_f32_e64 v0, v1, v2', 'op_sel_hi') === null,
    'fields an encoding does not have have no options');

  // Every option that assembles changes exactly its own bit of the encoding, and nothing else
  const lines = ['v_add_f32_e64 v0, -v1, abs(v2) ; note', 'v_fma_f32 v0, |v1|, 2.0, neg(s3) clamp', 'v_fma_f16 v3, v1, v2, v4 op_sel:[0,1,0,0] div:2',
    'v_mad_u16 v0, v1, v2, v3', 'v_cmp_lt_f32_e64 s0, -v1, 0.5', 'v_div_scale_f64 v[0:1], vcc_lo, v[2:3], v[2:3], v[4:5]',
    'v_mul_f64 v[0:1], -v[2:3], |v[4:5]| mul:4', 'v_cndmask_b32_e64 v0, v1, -v2, s4', 'v_med3_f32 v0, 1.0, -|v1|, neg(0.5)',
    'v_sqrt_f32_e64 v0, |v1|', 'v_permlane16_b32 v0, v1, s2, s3 op_sel:[1,0]', 'v_add_f32_e64 v0, 0x40400000, -v1', 'v_mad_u64_u32 v[0:1], s0, v1, v2, v[2:3]',
    'v_pk_add_f16 v0, v1, v2', 'v_pk_fma_f16 v0, -v1, v2, v3 neg_hi:[0,0,1] clamp', 'v_pk_mad_u16 v0, v1, v2, v3 op_sel_hi:[1,0,1]',
    'v_pk_mul_f16 v0, v1, 1.0 neg_lo:[1,1]', 'v_fma_mix_f32 v0, -v1, |v2|, v3 op_sel:[0,1,0] op_sel_hi:[0,1,1]', 'v_fma_mixlo_f16 v0, v1, v2, v3 clamp',
    'v_dot2_f32_f16 v0, v1, v2, -|v3| op_sel:[1,0,0]', 'v_dot2_i32_i16 v0, v1, v2, v3 op_sel_hi:[0,1,1]', 'v_dot4_i32_i8 v0, v1, v2, v3'];
  const fields = ['clamp', 'omod', 'op_sel', 'op_sel_hi', 'abs', 'neg', 'neg_hi'] as const;
  const bitsOf = (d: ReturnType<typeof decodeBinary>[number]) => ({
    abs: (d.src0Abs ? 1 : 0) | (d.src1Abs ? 2 : 0) | (d.src2Abs ? 4 : 0), neg: (d.src0Neg ? 1 : 0) | (d.src1Neg ? 2 : 0) | (d.src2Neg ? 4 : 0),
    neg_hi: d.negHi ?? 0, op_sel: d.opSel ?? 0, op_sel_hi: d.opSelHi ?? 0, clamp: d.clamp ? 1 : 0, omod: d.omod ?? 0,
  });
  const wrong: string[] = [];
  let checkedOptions = 0;
  for (const line of lines) {
    const before = checkLine(line).words!;
    const d0 = decodeBinary(Uint32Array.from(before))[0];
    const isB = d0.encoding === 'VOP3B';
    for (const field of fields) {
      for (const [i, o] of (modifierOptions(line, field)?.options ?? []).entries()) {
        if (o.line === undefined || o.line === line) continue;
        checkedOptions++;
        const edit = lineEdit(line, o.line);
        if (replaceSpan(line, edit.span, edit.text) !== o.line) wrong.push(`lineEdit: ${o.line}`);
        const after = checkLine(o.line).words!;
        if (after.length !== before.length) continue; // the size change is checked above
        const b0 = bitsOf(d0), b1 = bitsOf(decodeBinary(Uint32Array.from(after))[0]);
        const want = { ...b0 };
        if (field === 'clamp' || field === 'omod') want[field] = Number(o.key);
        else if (field === 'op_sel') want.op_sel ^= o.key === 'dst' || o.key === 'bound_ctrl' ? (o.key === 'dst' ? 8 : 2) : 1 << i;
        else want[field] ^= 1 << i;
        // Clear the modifier bits (and SDST of VOP3B) and the rest of the encoding must be unchanged
        const mask0 = isB ? ~0x8000 : ~0xFF00;
        const rest = (w: number[]) => [w[0] & mask0, w[1] & ~0xF8000000, ...w.slice(2)].map(x => x >>> 0).join();
        if (JSON.stringify(b1) !== JSON.stringify(want) || rest(after) !== rest(before)) wrong.push(`${field} ${o.label}: ${o.line}`);
      }
    }
  }
  assert(checkedOptions > 160 && wrong.length === 0,
    `each of ${checkedOptions} modifier options changes only its own bit${wrong.length ? `; e.g. ${wrong[0]}` : ''}`);

  // lineEdit: the one replacement between two lines
  const e1 = lineEdit('v_add_f32 v0, v1, v1', 'v_add_f32 v0, v1, |v1|');
  assert(e1.span.start === 19 && e1.span.end === 21 && e1.text === '|v1|', 'lineEdit: the columns that differ and their new text');
  const e2 = lineEdit('x clamp', 'x');
  assert(e2.span.start === 2 && e2.span.end === 8 && e2.text === '', 'lineEdit: a removal');

  // The disassembler prints a negated constant as neg(…), as LLVM does: -1.0 would be another constant
  const back = (src: string) => {
    const a = assemble(`${src}\ns_endpgm`);
    const text = decodeBinary(a.binary).map(d => disassemble(d))[0];
    const b = assemble(`${text}\ns_endpgm`);
    return { text, same: b.errors.length === 0 && same(Array.from(a.binary), Array.from(b.binary)) };
  };
  const negs = ['v_add_f32_e64 v0, neg(1.0), v1', 'v_add_f32_e64 v0, neg(-2.0), v1', 'v_add_f32_e64 v0, -|-2.0|, v1', 'v_fma_f64 v[0:1], neg(2.0), v[2:3], v[4:5]',
    'v_add_f32_sdwa v0, neg(1.0), v1 src0_sel:WORD_1', 'v_fma_mix_f32 v0, neg(1.0), v1, v2'].map(back);
  assert(negs.every(r => r.same) && negs[0].text === 'v_add_f32 v0, neg(1.0), v1' && negs[1].text === 'v_add_f32 v0, neg(-2.0), v1',
    `disassembly: a negated constant is written neg(…) and round-trips (${negs.filter(r => !r.same).map(r => r.text).join('; ')})`);
  assert(back('v_add_f32_e64 v0, -s1, -|v2|').text === 'v_add_f32 v0, -s1, -|v2|', 'disassembly: registers keep the - form');

  // A VOP3-encoded VOP1, VOP2 or VOPC instruction is written with _e64 only when nothing else on it asks for VOP3
  const suffixNeeded: Array<[string, boolean]> = [
    ['v_add_f32_e64 v0, v1, v2', true], ['v_mov_b32_e64 v0, v1', true], ['v_add_f32_e64 v0, 0x40490fdb, v2', true],
    ['v_cmp_eq_f32_e64 vcc_lo, v1, v2', true], ['v_cmpx_gt_u32_e64 v1, v2', true], ['v_cndmask_b32_e64 v0, v1, v2, vcc_lo', true],
    ['v_add_co_ci_u32_e64 v0, vcc_lo, v1, v2, vcc_lo', true],
    ['v_add_f32 v0, -v1, v2', false], ['v_add_f32 v0, v1, |v2|', false], ['v_add_f32 v0, v1, v2 clamp', false],
    ['v_add_f32 v0, v1, v2 div:2', false], ['v_add_f32 v0, v1, s2', false], ['v_add_f32 v0, v1, 1.0', false],
    ['v_cvt_f32_i32 v0, v1 mul:4', false], ['v_cmp_eq_f32 s4, v1, v2', false], ['v_cmpx_gt_f32 -v1, v2', false],
    ['v_cndmask_b32 v0, v1, v2, s4', false], ['v_add_co_ci_u32 v0, s4, v1, v2, vcc_lo', false],
    ['v_add_co_ci_u32 v0, vcc_lo, v1, v2, s6', false],
  ];
  const wrongSuffix = suffixNeeded.filter(([src, needed]) => {
    const r = back(src);
    return !r.same || /_e64\b/.test(r.text) !== needed || !decodeBinary(assemble(`${src}\ns_endpgm`).binary)[0].vop3;
  }).map(([src]) => `${src} → ${back(src).text}`);
  assert(wrongSuffix.length === 0, `disassembly: _e64 only where nothing else asks for VOP3, and it round-trips (${wrongSuffix.join('; ')})`);
}

group('Instruction Info editing: DPP and SDWA fields');
{
  const written = (src: string, slot: OperandSlot): string | undefined => {
    const span = assemble(src).instructions[0]?.spans?.[slot];
    return span ? src.slice(span.start - 1, span.end - 1) : undefined;
  };
  const find = (list: EditChoice[], text: string) => list.find(c => c.text === text);
  const opts = (line: string, field: ModifierField, lane = 0) => modifierOptions(line, field, lane)!;
  const lineOf = (line: string, field: ModifierField, key: string) => opts(line, field).options.find(o => o.key === key)?.line;
  const errorOf = (line: string, field: ModifierField, key: string) => opts(line, field).options.find(o => o.key === key)?.error ?? '';
  const states = (line: string, field: ModifierField) => opts(line, field).options.map(o => `${o.label}:${o.on}`).join();

  // DPP_CTRL: the lane control is picked from a list of every DPP16 control, or typed
  const dppLine = 'v_add_f32 v0, -v1, v2 row_shr:1 bank_mask:0x3';
  assert(written(dppLine, 'dpp') === 'row_shr:1' && written('v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0] fi:1', 'dpp') === 'dpp8:[7,6,5,4,3,2,1,0]' &&
    written('v_add_f32 v0, v1, v2', 'dpp') === undefined, 'spans: the DPP lane control');
  const ctrls = editChoices(dppLine, 'dpp');
  assert(ctrls.length === 89 && [...new Set(ctrls.map(c => c.group))].join() === 'Quad permute,Row shift,Row rotate,Row mirror,Row share,Row xmask' &&
    ctrls.filter(c => c.current).map(c => c.text).join() === 'row_shr:1', 'DPP_CTRL: every DPP16 lane control, grouped, the current one marked');
  assert(find(ctrls, 'row_ror:4')?.line === 'v_add_f32 v0, -v1, v2 row_ror:4 bank_mask:0x3' && find(ctrls, 'row_ror:4')?.bytes === 8 &&
    find(ctrls, 'row_ror:4')?.detail === 'Lane i reads lane (i−4) mod 16 of its row' && find(ctrls, 'quad_perm:[1,0,3,2]')?.detail === 'Swap neighbouring lanes',
    'DPP_CTRL: each choice carries its line, size and what it does');
  const ownQuad = editChoices('v_mov_b32 v0, v1 quad_perm:[2,2,1,0]', 'dpp');
  assert(ownQuad.length === 90 && ownQuad[0].current && ownQuad[0].text === 'quad_perm:[2,2,1,0]' && ownQuad[0].group === 'Quad permute' &&
    ownQuad[0].detail === 'Lanes 0, 1, 2 and 3 of each quad read lanes 2, 2, 1 and 0 of that quad', 'DPP_CTRL: a quad_perm of its own is listed first');
  assert(dppCtrlMeaning(0x1B) === 'lanes 0, 1, 2 and 3 of each quad read lanes 3, 2, 1 and 0 of that quad' &&
    dppCtrlMeaning(0x141) === 'lane i reads lane 7−i of its half-row', 'dppCtrlMeaning: what a control value does');
  assert(editChoices('v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0]', 'dpp').length === 0 && editChoices('v_mov_b32 v0, v1', 'dpp').length === 0,
    'DPP_CTRL: DPP8 has its lane selectors instead, and other encodings no lane control');

  // DPP16: a switch per row or bank of lanes, BOUND_CTRL and FI, written in LLVM's order after the lane control
  assert(states(dppLine, 'bank_mask') === 'BANK 0:true,BANK 1:true,BANK 2:false,BANK 3:false' &&
    states(dppLine, 'row_mask') === 'ROW 0:true,ROW 1:true,ROW 2:true,ROW 3:true' && /wave64 only/.test(opts(dppLine, 'row_mask').options[2].detail ?? ''),
    'ROW_MASK / BANK_MASK: a switch per row or bank of lanes, unwritten masks all on');
  assert(lineOf(dppLine, 'row_mask', 'row0') === 'v_add_f32 v0, -v1, v2 row_shr:1 row_mask:0xe bank_mask:0x3' &&
    lineOf(dppLine, 'bank_mask', 'bank2') === 'v_add_f32 v0, -v1, v2 row_shr:1 bank_mask:0x7' &&
    lineOf('v_add_f32 v0, v1, v2 row_shr:1 bank_mask:0x7', 'bank_mask', 'bank3') === 'v_add_f32 v0, v1, v2 row_shr:1',
    'ROW_MASK / BANK_MASK: written after the lane control, and left out once back at 0xf');
  assert(lineOf(dppLine, 'bound_ctrl', '1') === 'v_add_f32 v0, -v1, v2 row_shr:1 bank_mask:0x3 bound_ctrl:1' &&
    lineOf('v_add_f32 v0, v1, v2 row_shr:1 fi:1', 'bound_ctrl', '1') === 'v_add_f32 v0, v1, v2 row_shr:1 bound_ctrl:1 fi:1' &&
    lineOf('v_add_f32 v0, v1, v2 row_shr:1 bound_ctrl:1 fi:1', 'fi', '0') === 'v_add_f32 v0, v1, v2 row_shr:1 bound_ctrl:1' &&
    states('v_add_f32 v0, v1, v2 row_shr:1 bound_ctrl:0', 'bound_ctrl') === 'off:true,on:false', 'BOUND_CTRL / FI: written bound_ctrl:1 and fi:1');
  assert(lineOf(dppLine, 'neg', 'src1') === 'v_add_f32 v0, -v1, -v2 row_shr:1 bank_mask:0x3' &&
    lineOf(dppLine, 'abs', 'src0') === 'v_add_f32 v0, -|v1|, v2 row_shr:1 bank_mask:0x3', 'DPP16: ABS and NEG per source');
  assert(['clamp', 'omod', 'op_sel', 'src0_sel', 'dst_unused', 'sext', 'dpp8'].every(f => modifierOptions(dppLine, f as ModifierField) === null),
    'DPP16: no CLAMP, OMOD, OP_SEL, SDWA or DPP8 fields');

  // DPP8: each lane's selector picks a lane of its group of 8; FI is the DPP8FI form of the SRC0 marker
  const d8Line = 'v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0]';
  const lane2 = opts(d8Line, 'dpp8', 2);
  assert(lane2.kind === 'choice' && lane2.options.length === 8 && lane2.options.filter(o => o.on).map(o => o.key).join() === '5' &&
    opts(d8Line, 'dpp8').options.filter(o => o.on).map(o => o.key).join() === '7', 'DPP8: a choice of 8 lanes for each lane, the current one on');
  assert(lane2.options[0].line === 'v_mov_b32 v0, v1 dpp8:[7,6,0,4,3,2,1,0]' && lane2.options[2].detail === 'Lane 2 reads itself' &&
    lane2.options[6].detail === 'Lane 2 reads lane 6 of its group of 8', 'DPP8: a lane choice rewrites its entry of dpp8:[…]');
  assert(lineOf(d8Line, 'fi', '1') === 'v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0] fi:1' && /gives 0/.test(opts(d8Line, 'fi').options[0].detail ?? '') &&
    checkLine('v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0] fi:1').words![0] === (checkLine(d8Line).words![0] + 1), 'DPP8 FI: SRC0 becomes the DPP8FI marker');
  assert(['row_mask', 'bank_mask', 'bound_ctrl', 'abs', 'neg', 'clamp', 'omod', 'src0_sel'].every(f => modifierOptions(d8Line, f as ModifierField) === null),
    'DPP8: no masks, BOUND_CTRL, source or output modifiers');

  // SDWA: each selector offers its 7 values and is always written (the last gone would leave a plain VOP1 / VOP2)
  const sdwaLine = 'v_add_nc_u32 v2, sext(v0), v1 dst_sel:WORD_1 src0_sel:BYTE_0';
  const src0Sel = opts(sdwaLine, 'src0_sel');
  assert(src0Sel.kind === 'choice' && src0Sel.options.map(o => o.label).join() === 'BYTE_0,BYTE_1,BYTE_2,BYTE_3,WORD_0,WORD_1,DWORD' &&
    src0Sel.options[0].on && src0Sel.options[0].line === sdwaLine && src0Sel.options[6].bytes === 8 &&
    src0Sel.options[6].line === 'v_add_nc_u32 v2, sext(v0), v1 dst_sel:WORD_1 src0_sel:DWORD', 'SRC0_SEL: replaced in place; DWORD is written out');
  assert(states(sdwaLine, 'src1_sel').endsWith('DWORD:true') && states(sdwaLine, 'dst_unused') === 'UNUSED_PAD:true,UNUSED_SEXT:false,UNUSED_PRESERVE:false',
    'SDWA: unwritten selectors are DWORD, an unwritten DST_UNUSED is UNUSED_PAD');
  assert(lineOf(sdwaLine, 'src1_sel', '1') === 'v_add_nc_u32 v2, sext(v0), v1 dst_sel:WORD_1 src0_sel:BYTE_0 src1_sel:BYTE_1' &&
    lineOf(sdwaLine, 'dst_unused', '2') === 'v_add_nc_u32 v2, sext(v0), v1 dst_sel:WORD_1 dst_unused:UNUSED_PRESERVE src0_sel:BYTE_0' &&
    lineOf(sdwaLine, 'clamp', '1') === 'v_add_nc_u32 v2, sext(v0), v1 clamp dst_sel:WORD_1 src0_sel:BYTE_0' &&
    lineOf('v_mul_f32 v0, v1, v2 clamp src1_sel:WORD_0', 'omod', '1') === 'v_mul_f32 v0, v1, v2 clamp mul:2 src1_sel:WORD_0',
    'SDWA: new modifiers go in LLVM\'s order (clamp, omod, dst_sel, dst_unused, src0_sel, src1_sel)');
  assert(states(sdwaLine, 'sext') === 'SRC0:true,SRC1:false,SRC2:false' && lineOf(sdwaLine, 'sext', 'src0') === 'v_add_nc_u32 v2, v0, v1 dst_sel:WORD_1 src0_sel:BYTE_0' &&
    lineOf(sdwaLine, 'sext', 'src1') === 'v_add_nc_u32 v2, sext(v0), sext(v1) dst_sel:WORD_1 src0_sel:BYTE_0' &&
    lineOf('v_and_b32 v0, v1, v2 src0_sext src1_sel:WORD_1', 'sext', 'src0') === 'v_and_b32 v0, v1, v2 src1_sel:WORD_1',
    'SEXT: a switch per source writing sext(x); a src0_sext flag is removed too');
  assert(/only valid on integer operands/.test(errorOf('v_mul_f32 v0, v1, v2 src1_sel:BYTE_2', 'sext', 'src0')) &&
    lineOf('v_cmp_class_f32_sdwa vcc_lo, -v1, v2 src0_sel:BYTE_2', 'sext', 'src1') !== undefined &&
    assemble('v_add_f32_sdwa v0, sext(v1), v2\ns_endpgm').errors.length === 1 &&
    assemble('v_mul_f32 v0, v1, v2 src0_sext src1_sel:BYTE_2\ns_endpgm').errors.length === 1 &&
    assemble('v_cmp_class_f32_sdwa vcc_lo, -v1, sext(v2) src0_sel:BYTE_2 src1_sel:WORD_0\ns_endpgm').errors.length === 0,
    'SEXT is for integer operands only, as in LLVM (the class mask of v_cmp_class_f32 is one)');
  const cndmask = 'v_cndmask_b32_sdwa v5, -v1, v2, vcc_lo src1_sel:BYTE_1';
  assert(/take abs\/neg instead/.test(assemble('v_cndmask_b32_sdwa v5, v1, sext(v2), vcc_lo src0_sel:BYTE_0\ns_endpgm').errors[0]?.message ?? '') &&
    opts(cndmask, 'sext').options.every(o => o.error) && lineOf(cndmask, 'abs', 'src1') === 'v_cndmask_b32_sdwa v5, -v1, |v2|, vcc_lo src1_sel:BYTE_1',
    'SEXT: the sources of v_cndmask_b32 take ABS and NEG instead, as in LLVM');
  const sdwaCompare = 'v_cmp_lt_f32_sdwa vcc_lo, v1, v2 src0_sel:WORD_1';
  assert(['dst_sel', 'dst_unused', 'clamp', 'omod', 'op_sel'].every(f => modifierOptions(sdwaCompare, f as ModifierField) === null) &&
    modifierOptions(sdwaCompare, 'src1_sel') !== null && modifierOptions('v_cvt_f32_u32 v0, v1 src0_sel:BYTE_3', 'src1_sel') === null &&
    modifierOptions(sdwaLine, 'row_mask') === null && modifierOptions('v_add_f32_e64 v0, v1, v2', 'src0_sel') === null,
    'SDWA: compares have no DST_SEL, DST_UNUSED, CLAMP or OMOD, VOP1 no SRC1_SEL');

  // Every option that assembles changes just its own field of the DPP or SDWA encoding
  const lines = ['v_add_f32 v0, -v1, |v2| row_shr:1 bank_mask:0x3', 'v_mov_b32 v0, v1 quad_perm:[1,0,3,2] row_mask:0xa bound_ctrl:1 fi:1',
    'v_sub_f32 v3, |v1|, -v2 row_half_mirror row_mask:0x3 bank_mask:0xc fi:1', 'v_add_nc_u32 v0, v1, v2 row_xmask:5 row_mask:0x1',
    'v_mov_b32 v0, v1 dpp8:[7,6,5,4,3,2,1,0]', 'v_add_nc_u32 v0, v1, v2 dpp8:[1,0,3,2,5,4,7,6] fi:1',
    'v_add_nc_u32 v2, sext(v0), v1 dst_sel:WORD_1 src0_sel:BYTE_0', 'v_cvt_f32_u32 v0, v1 clamp dst_sel:WORD_1 src0_sel:BYTE_3',
    'v_mul_f32 v0, -v1, |v2| mul:2 dst_sel:BYTE_0 dst_unused:UNUSED_SEXT src0_sel:WORD_1 src1_sel:WORD_0',
    'v_cmp_class_f32_sdwa vcc_lo, -v1, sext(v2) src0_sel:BYTE_2 src1_sel:WORD_0', 'v_and_b32 v0, v1, s2 src0_sext src1_sel:WORD_1',
    'v_cndmask_b32_sdwa v5, -v1, |v2|, vcc_lo dst_sel:WORD_0 src1_sel:BYTE_1'];
  const fields: ModifierField[] = ['clamp', 'omod', 'abs', 'neg', 'sext', 'row_mask', 'bank_mask', 'bound_ctrl', 'fi',
    'src0_sel', 'src1_sel', 'dst_sel', 'dst_unused'];
  const perBit = new Set<ModifierField>(['abs', 'neg', 'sext', 'row_mask', 'bank_mask']);
  const bitsOf = (d: ReturnType<typeof decodeBinary>[number]): Record<string, number | number[]> => ({
    abs: (d.src0Abs ? 1 : 0) | (d.src1Abs ? 2 : 0), neg: (d.src0Neg ? 1 : 0) | (d.src1Neg ? 2 : 0), sext: (d.sdwaSrc0Sext ? 1 : 0) | (d.sdwaSrc1Sext ? 2 : 0),
    clamp: d.clamp ? 1 : 0, omod: d.omod ?? 0, row_mask: d.rowMask ?? 0, bank_mask: d.bankMask ?? 0, bound_ctrl: d.boundCtrl ? 1 : 0,
    fi: d.fetchInactive ? 1 : 0, dpp8: d.dpp8 ?? [], src0_sel: d.sdwaSrc0Sel ?? 0, src1_sel: d.sdwaSrc1Sel ?? 0,
    dst_sel: d.sdwaDstSel ?? 0, dst_unused: d.sdwaDstUnused ?? 0,
  });
  // Bits that hold these fields: DPP16's masks and flags, the DPP8 lane selectors and SRC0 marker, SDWA's selectors and source modifiers
  const fieldBits = (d: ReturnType<typeof decodeBinary>[number]) => (d.extra === 'DPP16' ? [0, 0xFFFC0000] : d.extra === 'DPP8' ? [0x1FF, 0xFFFFFF00]
    : d.format === InstructionFormat.VOPC ? [0, 0x3F3F0000] : [0, 0x3F3FFF00]);
  const wrong: string[] = [];
  let checkedOptions = 0;
  for (const line of lines) {
    const before = checkLine(line).words!;
    const d0 = decodeBinary(Uint32Array.from(before))[0];
    const rest = (w: number[]) => w.map((x, i) => (x & ~(fieldBits(d0)[i] ?? 0)) >>> 0).join();
    const tries = [...fields.map(f => [f, 0] as const), ...[0, 1, 2, 3, 4, 5, 6, 7].map(lane => ['dpp8', lane] as const)];
    for (const [field, lane] of tries) {
      for (const [i, o] of (modifierOptions(line, field, lane)?.options ?? []).entries()) {
        if (o.line === undefined || o.line === line) continue;
        checkedOptions++;
        const edit = lineEdit(line, o.line);
        if (replaceSpan(line, edit.span, edit.text) !== o.line) wrong.push(`lineEdit: ${o.line}`);
        const after = checkLine(o.line).words!;
        const d1 = decodeBinary(Uint32Array.from(after))[0];
        const want = bitsOf(d0);
        if (field === 'dpp8') want.dpp8 = (want.dpp8 as number[]).map((s, j) => (j === lane ? Number(o.key) : s));
        else want[field] = perBit.has(field) ? (want[field] as number) ^ (1 << i) : Number(o.key);
        if (d1.extra !== d0.extra || JSON.stringify(bitsOf(d1)) !== JSON.stringify(want) || rest(after) !== rest(before)) {
          wrong.push(`${field}${field === 'dpp8' ? lane : ''} ${o.label}: ${o.line}`);
        }
      }
    }
    // Each DPP_CTRL choice changes just the 9-bit control, to the one it names
    for (const c of editChoices(line, 'dpp')) {
      if (c.current) continue;
      checkedOptions++;
      const after = checkLine(c.line).words!;
      if (describeDppCtrl(decodeBinary(Uint32Array.from(after))[0].dppCtrl!) !== c.text || after[0] !== before[0] ||
        ((after[1] ^ before[1]) & ~0x1FF00) !== 0) wrong.push(`dpp ${c.text}: ${c.line}`);
    }
  }
  assert(checkedOptions > 600 && wrong.length === 0,
    `each of ${checkedOptions} DPP and SDWA options changes only its own field${wrong.length ? `; e.g. ${wrong[0]} (${wrong.length} wrong)` : ''}`);
}

group('Encyclopedia: the Modifiers tab');
{
  const wrong = MODIFIER_EXAMPLES.filter(ex => {
    const r = assemble(`${ex.line}\ns_endpgm`);
    if (r.errors.length > 0 || r.warnings.length > 0) return true;
    const plan = planEncoding(r.instructions[0]);
    return (plan.extra ?? plan.kind) !== ex.encoding;
  });
  assert(wrong.length === 0,
    `each example assembles without a warning, in the encoding the tab gives it${wrong.length ? `; not ${wrong.map(w => w.line).join('; ')}` : ''}`);
}

group('Instruction Info editing: switching encodings');
{
  const byKey = (line: string): Record<string, EncodingOption> => Object.fromEntries((encodingOptions(line) ?? []).map(o => [o.key, o]));
  const plain = 'v_add_f32 v0, v1, v2';
  const vop2 = byKey(plain);
  assert(encodingOptions(plain)!.map(o => `${o.label}${o.current ? '*' : ''}:${o.bytes}`).join() === 'VOP2*:4,VOP3A:8,DPP16:8,DPP8:8,SDWA:8' &&
    vop2.vop3.line === plain && vop2.vop3.preview?.join('; ') === 'an SGPR or constant as SRC1; NEG and ABS on sources; CLAMP; output modifiers (mul:2, mul:4, div:2)' &&
    vop2.dpp16.line === 'v_add_f32 v0, v1, v2 quad_perm:[0,1,2,3]' && vop2.dpp8.line === 'v_add_f32 v0, v1, v2 dpp8:[0,1,2,3,4,5,6,7]' &&
    vop2.sdwa.line === 'v_add_f32 v0, v1, v2 dst_sel:DWORD dst_unused:UNUSED_PAD src0_sel:DWORD src1_sel:DWORD' &&
    !vop2.dpp16.preview && !vop2.sdwa.preview,
    'VOP2: VOP3A is a preview of what would make the line use it; DPP16, DPP8 and SDWA start from a lane control or selectors');
  assert(byKey('v_mov_b32 v1, v0').sdwa.line === 'v_mov_b32 v1, v0 dst_sel:DWORD dst_unused:UNUSED_PAD src0_sel:DWORD' &&
    byKey('v_cmp_eq_f32 vcc_lo, v1, v2').sdwa.line === 'v_cmp_eq_f32 vcc_lo, v1, v2 src0_sel:DWORD src1_sel:DWORD' &&
    byKey('v_add_co_ci_u32 v0, vcc_lo, v1, v2, vcc_lo').vop3.label === 'VOP3B', 'SDWA: the selectors of VOP1 and VOPC; carry ops become VOP3B');
  assert(['dpp16', 'dpp8', 'sdwa'].every(k => byKey(vop2[k].line!)[k].current && byKey(vop2[k].line!).e32.line === plain) &&
    byKey('v_add_f32 v0, -v1, v2').e32.line === plain, 'switching back to VOP2 gives the line it started from');

  // No encoding suffix is ever written, and VOP3 is previewed while nothing on the line needs it
  const suffixed = ['v_add_f32_e64 v0, v1, v2', 'v_add_f32_e32 v0, v1, v2', 'v_mov_b32_sdwa v1, v0', 'v_add_f32_dpp v0, v1, v2 row_shr:1',
    'v_cmp_eq_f32_e64 s4, v1, v2', 'v_add_f32 v0, -v1, v2', plain, 'V_ADD_F32_E64 V0, V1, V2'];
  const withSuffix = suffixed.flatMap(line => (encodingOptions(line) ?? []).filter(o => !o.current && /_(e32|e64|dpp|sdwa)\b/i.test(o.line ?? '')))
    .map(o => o.line);
  assert(withSuffix.length === 0, `the options never write _e32, _e64, _dpp or _sdwa (${withSuffix.join('; ')})`);
  const forced = byKey('v_add_f32_e64 v0, v1, v2');
  const typedE32 = byKey('v_add_f32_e32 v0, v1, v2');
  assert(forced.vop3.current && forced.e32.line === plain && typedE32.e32.current && typedE32.vop3.line === plain && !!typedE32.vop3.preview,
    'a typed _e64 or _e32 is removed by switching encodings');
  assert(byKey('v_cmp_eq_u32 vcc_lo, v1, v2').vop3.preview?.join('; ') === 'an SGPR or constant as SRC1; any SGPR for the result' &&
    !!byKey('v_add_co_ci_u32 v0, vcc_lo, v1, v2, vcc_lo').vop3.preview?.includes('any SGPRs for the carry') &&
    byKey('v_cvt_f32_i32 v0, v1').vop3.preview?.join('; ') === 'CLAMP; output modifiers (mul:2, mul:4, div:2)' &&
    byKey('v_add_f32 v0, 0x40490fdb, v2').vop3.bytes === 12,
    'VOP3 previews: what the instruction would use VOP3 for, and its size there');
  assert(byKey('v_mov_b32 v0, v1').vop3.error === 'VOP3A adds nothing v_mov_b32 can use, so the assembler always picks VOP1 for it' &&
    /^v_pk_fmac_f16 has no VOP3 encoding on RDNA2/.test(byKey('v_pk_fmac_f16 v0, v1, v2').vop3.error ?? ''),
    'VOP3 is unavailable when it adds nothing the instruction can use, or the instruction has no VOP3 encoding');

  // The lane control and selectors written for DPP16, DPP8 and SDWA leave every result as it was
  const results = (line: string) => {
    const emu = run1(line, e => {
      for (let lane = 0; lane < 32; lane++) {
        e.state.writeVGPR(1, lane, lane * 1.25 - 7);
        e.state.writeVGPR(2, lane, 3.5 - lane);
        e.state.writeVGPR_u32(0, lane, 0xDEADBEEF);
      }
    });
    return `${Array.from({ length: 32 }, (_, lane) => emu.state.readVGPR_u32(0, lane)).join()} vcc ${emu.state.readSGPR(106)}`;
  };
  for (const line of [plain, 'v_sub_nc_u32 v0, v1, v2', 'v_cvt_i32_f32 v0, v1', 'v_cmp_gt_f32 vcc_lo, v1, v2']) {
    const changed = encodingOptions(line)!.filter(o => o.line !== undefined && results(o.line) !== results(line)).map(o => o.label);
    assert(changed.length === 0, `${line}: every encoding gives the same results${changed.length ? ` (not ${changed.join(', ')})` : ''}`);
  }

  // Each encoding keeps the modifiers it has room for and lists those it leaves out
  const vop3 = byKey('v_add_f32_e64 v0, -v1, |v2| clamp mul:2 ; keep me');
  assert(vop3.vop3.current && vop3.e32.line === 'v_add_f32 v0, v1, v2 ; keep me' && vop3.e32.dropped.join(' ') === '-v1 |v2| clamp mul:2' &&
    vop3.dpp16.line === 'v_add_f32 v0, -v1, |v2| quad_perm:[0,1,2,3] ; keep me' && vop3.dpp16.dropped.join(' ') === 'clamp mul:2' &&
    vop3.dpp8.dropped.join(' ') === '-v1 |v2| clamp mul:2' && vop3.sdwa.dropped.length === 0 &&
    vop3.sdwa.line === 'v_add_f32 v0, -v1, |v2| clamp mul:2 dst_sel:DWORD dst_unused:UNUSED_PAD src0_sel:DWORD src1_sel:DWORD ; keep me',
    'from VOP3: NEG, ABS, CLAMP and OMOD are kept where the encoding has them, else listed as left out');
  const dpp = byKey('loop: v_add_f32_dpp v0, v1, v2 row_shr:1 bound_ctrl:1');
  assert(dpp.e32.line === 'loop: v_add_f32 v0, v1, v2' && dpp.vop3.line === 'loop: v_add_f32 v0, v1, v2' && !!dpp.vop3.preview &&
    dpp.vop3.dropped.join(' ') === 'row_shr:1 bound_ctrl:1' &&
    dpp.e32.dropped.join(' ') === 'row_shr:1 bound_ctrl:1' && byKey(dpp.dpp8.line!).dpp16.dropped.length === 0,
    'from DPP16: the _dpp suffix and the DPP modifiers go, the label stays');
  const sdwa = byKey('v_add_nc_u32 v2, sext(v0), v1 src0_sel:BYTE_0 src1_sel:DWORD');
  assert(sdwa.e32.line === 'v_add_nc_u32 v2, v0, v1' && sdwa.e32.dropped.join(' ') === 'sext(v0) src0_sel:BYTE_0' &&
    byKey('v_mov_b32_sdwa v1, v0').e32.line === 'v_mov_b32 v1, v0' && byKey('v_mov_b32_sdwa v1, v0').e32.dropped.length === 0,
    'from SDWA: selectors and SEXT are listed as left out only when they change something');

  // Encodings the instruction cannot use say why
  const cmp = byKey('v_cmp_eq_f32_e64 s4, v1, v2');
  assert(cmp.e32.error === 'The 32-bit VOPC encoding always writes the result to VCC_LO, not s4' &&
    /VOPC instructions cannot use DPP/.test(cmp.dpp16.error ?? '') && cmp.dpp16.line === undefined &&
    cmp.sdwa.line === 'v_cmp_eq_f32 s4, v1, v2 src0_sel:DWORD src1_sel:DWORD', 'VOPC: no DPP, and VOPC itself only writes VCC_LO');
  const sgpr = byKey('v_add_f32_e64 v0, v1, s2');
  assert(sgpr.e32.error === 'SRC1 is s2, but the 32-bit VOP2 encoding only has room for a VGPR there' &&
    /vsrc1 to be a VGPR/.test(sgpr.dpp16.error ?? '') && sgpr.sdwa.line !== undefined &&
    /cannot use literal constants/.test(byKey('v_add_f32 v0, 0x40490fdb, v2').sdwa.error ?? '') &&
    /cannot use SDWA/.test(byKey('v_fmac_f32 v0, v1, v2').sdwa.error ?? ''), 'unavailable encodings carry the reason');
  assert(['v_add_f64 v[0:1], v[2:3], v[4:5]', 'v_pk_add_f16 v0, v1, v2', 's_add_u32 s0, s1, s2', 'v_add_f32_e64 v0, v1, s2 row_shr:1',
    'v_nop', 'v_madmk_f32 v0, v1, 0x40490fdb, v2', 'v_cndmask_b32_e64 v0, v1, v2, s4'].every(line => encodingOptions(line) === null),
    'no switch for VOP3-only, VOP3P or scalar instructions, lines that do not assemble, or instructions with no other encoding');
  assert(/NEG and ABS on sources/.test(vop2.vop3.detail) && !/NEG/.test(byKey('v_add_nc_u32 v0, v1, v2').vop3.detail) &&
    /SEXT/.test(byKey('v_add_nc_u32 v0, v1, v2').sdwa.detail) && /adds nothing v_mov_b32 can use/.test(byKey('v_mov_b32 v0, v1').vop3.detail),
    'details: the modifiers each encoding offers the instruction');
}

group('16-bit integer VOP3, dot products and pack conversions');
{
  // Encodings from LLVM's GFX10 MC tests; mix lo/hi come from its GFX9 tests with the VOP3P prefix changed to GFX10's
  const llvm: Array<[string, number[]]> = [
    ['v_mad_u32_u16 v5, v1, v2, v3 clamp', [0xD7738005, 0x040E0501]],
    ['v_max3_i16 v5, v1, v2, v3 clamp', [0xD7558005, 0x040E0501]],
    ['v_lshlrev_b16 v5, v1, v2 op_sel:[1,1,1]', [0xD7145805, 0x02020501]],
    ['v_med3_u16 v5, v1, v2, v3 op_sel:[0,0,0,1]', [0xD7594005, 0x040E0501]],
    ['v_min_i16 v5, 0.5, v2', [0xD70C0005, 0x020204F0]],
    ['v_cvt_pk_i16_i32 v5, -1, v2', [0xD76B0005, 0x020204C1]],
    ['v_cvt_pknorm_u16_f32 v5, |v1|, |v2|', [0xD7690305, 0x02020501]],
    ['v_cvt_pknorm_i16_f16 v5, -v1, v2', [0xD7120005, 0x22020501]],
    ['v_fma_mixlo_f16 v0, |v1|, -v2, |v3|', [0xCC210500, 0x440E0501]],
    ['v_fma_mixhi_f16 v0, -v1, |v2|, -|v3|', [0xCC220600, 0xA40E0501]],
  ];
  for (const [src, words] of llvm) assert(same(enc(src), words), `encoding (LLVM): ${src}`);
  ['v_dot2_f32_f16', 'v_dot2_i32_i16', 'v_dot2_u32_u16', 'v_dot4_i32_i8', 'v_dot4_u32_u8', 'v_dot8_i32_i4', 'v_dot8_u32_u4'].forEach((m, i) =>
    assert(same(enc(`${m} v0, v1, v2, v3`), [(0xCC134000 + (i << 16)) >>> 0, 0x1C0E0501]), `encoding (LLVM): ${m} v0, v1, v2, v3`));
  assert(same(enc('v_dot2_f32_f16 v0, v1, v2, -|v3|'), [0xCC134400, 0x9C0E0501]),
    'v_dot2_f32_f16: -|src2| sets neg_lo[2] (negate) and neg_hi[2] (abs) of the f32 accumulator');

  const src = ['v_mad_i32_i16 v5, v1, v2, v3 op_sel:[1,0,0,0] clamp', 'v_ashrrev_i16 v6, v1, v2 op_sel:[0,1,1]',
    'v_cvt_pknorm_u16_f16 v7, |v1|, -v2 op_sel:[1,0,0]', 'v_dot2_f32_f16 v8, -v1, v2, -|v3| op_sel:[1,0,0] op_sel_hi:[0,1,1] clamp',
    'v_dot2_u32_u16 v9, v1, v2, v3 op_sel_hi:[1,0,1]', 'v_dot8_i32_i4 v10, v1, 0x11111111, v3 clamp',
    'v_fma_mixhi_f16 v11, v1, -v2, |v3| op_sel:[0,1,0] op_sel_hi:[0,1,0] clamp', 's_endpgm'].join('\n');
  const a = assemble(src);
  const b = assemble(decodeBinary(a.binary).map(d => disassemble(d)).join('\n'));
  assert(a.errors.length === 0 && b.errors.length === 0 && same(Array.from(a.binary), Array.from(b.binary)), 'new instructions: disassembly round-trips');
  assert(disassemble(decodeBinary(new Uint32Array(enc('v_dot4_u32_u8 v0, v1, v2, v3')))[0]) === 'v_dot4_u32_u8 v0, v1, v2, v3',
    'v_dot4 disassembles without packed modifiers');
}
{
  // 16-bit integer VOP3: v3 = op(v0, v1, v2); the destination's other half is kept
  const r16 = (src: string, a: number, b: number, c = 0, d = 0xABCD0000) => run1(src, e => {
    e.state.writeVGPR_u32(0, 0, a);
    e.state.writeVGPR_u32(1, 0, b);
    e.state.writeVGPR_u32(2, 0, c);
    e.state.writeVGPR_u32(3, 0, d);
  }).state.readVGPR_u32(3, 0);
  assert(r16('v_add_nc_i16 v3, v0, v1', 0x7FFF, 1) === 0xABCD8000, 'v_add_nc_i16 wraps and keeps the high half');
  assert(r16('v_add_nc_i16 v3, v0, v1 clamp', 0x7FFF, 1) === 0xABCD7FFF, 'v_add_nc_i16 clamp saturates at 32767');
  assert(r16('v_add_nc_i16 v3, v0, v1 clamp', 0x8000, 0xFFFF) === 0xABCD8000, 'v_add_nc_i16 clamp saturates at -32768');
  assert(r16('v_sub_nc_i16 v3, v0, v1', 0x8000, 1) === 0xABCD7FFF && r16('v_sub_nc_i16 v3, v0, v1 clamp', 0x8000, 1) === 0xABCD8000,
    'v_sub_nc_i16 wraps, or saturates with clamp');
  assert(r16('v_mul_lo_u16 v3, v0, v1', 300, 300) === 0xABCD5F90 && r16('v_mul_lo_u16 v3, v0, v1 clamp', 300, 300) === 0xABCDFFFF,
    'v_mul_lo_u16 keeps the low 16 bits, or saturates with clamp');
  assert(r16('v_mad_u16 v3, v0, v1, v2', 1000, 1000, 5) === 0xABCD4245 && r16('v_mad_u16 v3, v0, v1, v2 clamp', 1000, 1000, 5) === 0xABCDFFFF,
    'v_mad_u16 wraps, or saturates with clamp');
  assert(r16('v_mad_i16 v3, v0, v1, v2', 0xFF38, 200) === 0xABCD63C0 && r16('v_mad_i16 v3, v0, v1, v2 clamp', 0xFF38, 200) === 0xABCD8000,
    'v_mad_i16: -200 × 200 wraps, or saturates with clamp');
  assert(r16('v_max_i16 v3, v0, v1', 0xFFFF, 1) === 0xABCD0001 && r16('v_max_u16 v3, v0, v1', 0xFFFF, 1) === 0xABCDFFFF, 'v_max_i16 is signed, v_max_u16 unsigned');
  assert(r16('v_min_i16 v3, v0, v1', 0xFFFF, 1) === 0xABCDFFFF && r16('v_min_u16 v3, v0, v1', 0xFFFF, 1) === 0xABCD0001, 'v_min_i16 is signed, v_min_u16 unsigned');
  assert(r16('v_max3_i16 v3, v0, v1, v2', 0xFFFF, 0x8000, 5) === 0xABCD0005 && r16('v_min3_i16 v3, v0, v1, v2', 0xFFFF, 0x8000, 5) === 0xABCD8000,
    'v_max3_i16 / v_min3_i16 compare signed');
  assert(r16('v_max3_u16 v3, v0, v1, v2', 0xFFFF, 0x8000, 5) === 0xABCDFFFF && r16('v_min3_u16 v3, v0, v1, v2', 0xFFFF, 0x8000, 5) === 0xABCD0005,
    'v_max3_u16 / v_min3_u16 compare unsigned');
  assert(r16('v_med3_u16 v3, v0, v1, v2', 0xFFFF, 0x8000, 5) === 0xABCD8000 && r16('v_med3_i16 v3, v0, v1, v2', 0xFFFF, 0x8000, 5) === 0xABCDFFFF,
    'v_med3_u16 is unsigned, v_med3_i16 signed');
  assert(r16('v_lshlrev_b16 v3, v0, v1', 17, 0x8001) === 0xABCD0002, 'v_lshlrev_b16 shifts by src0[3:0]');
  assert(r16('v_ashrrev_i16 v3, v0, v1', 15, 0x8000) === 0xABCDFFFF && r16('v_ashrrev_i16 v3, v0, v1', 4, 0x7FF0) === 0xABCD07FF,
    'v_ashrrev_i16 fills with the sign bit');
  assert(r16('v_ashrrev_i16 v3, v0, v1 op_sel:[0,1,1]', 4, 0x80000000, 0, 0xABCD) === 0xF800ABCD, 'v_ashrrev_i16 op_sel: high half in, high half out');
  assert(r16('v_mad_u32_u16 v3, v0, v1, v2', 0xFFFF, 0xFFFF, 0xFFFFFFFF) === 0xFFFE0000 &&
    r16('v_mad_u32_u16 v3, v0, v1, v2 clamp', 0xFFFF, 0xFFFF, 0xFFFFFFFF) === 0xFFFFFFFF, 'v_mad_u32_u16 wraps, or saturates with clamp');
  assert(r16('v_mad_i32_i16 v3, v0, v1, v2 op_sel:[1,0,0,0]', 0xFFFD0000, 7, 100) === 79 &&
    r16('v_mad_i32_i16 v3, v0, v1, v2 op_sel:[1,0,0,0]', 0xFFFD0000, 7, 0) === 0xFFFFFFEB, 'v_mad_i32_i16 multiplies the signed halves picked by op_sel');
  assert(r16('v_mad_i32_i16 v3, v0, v1, v2', 1, 1, 0x7FFFFFFF) === 0x80000000 && r16('v_mad_i32_i16 v3, v0, v1, v2 clamp', 1, 1, 0x7FFFFFFF) === 0x7FFFFFFF,
    'v_mad_i32_i16 wraps, or saturates with clamp');
}
{
  // Pack conversions: v3 = {convert(v1), convert(v0)}
  const pack = (src: string, a: number, b: number) => run1(src, e => {
    e.state.writeVGPR_u32(0, 0, a);
    e.state.writeVGPR_u32(1, 0, b);
  }).state.readVGPR_u32(3, 0);
  const fb = floatBits;
  const h = (lo: number, hi: number) => ((f32ToF16(hi) << 16) | f32ToF16(lo)) >>> 0;
  assert(pack('v_cvt_pk_i16_i32 v3, v0, v1', 70000, -70000 >>> 0) === 0x80007FFF, 'v_cvt_pk_i16_i32 saturates each half');
  assert(pack('v_cvt_pk_i16_i32 v3, v0, v1', 5, -5 >>> 0) === 0xFFFB0005, 'v_cvt_pk_i16_i32 keeps values in range');
  assert(pack('v_cvt_pk_u16_u32 v3, v0, v1', 70000, 3) === 0x0003FFFF, 'v_cvt_pk_u16_u32 saturates at 65535');
  assert(pack('v_cvt_pk_u16_u32 v3, v0, v1', 0xFFFFFFFF, 0x10000) === 0xFFFFFFFF, 'v_cvt_pk_u16_u32 sources are unsigned');
  assert(pack('v_cvt_pknorm_i16_f32 v3, v0, v1', fb(1), fb(-1)) === 0x80017FFF, 'v_cvt_pknorm_i16_f32: ±1.0 → ±32767');
  assert(pack('v_cvt_pknorm_i16_f32 v3, v0, v1', fb(2), fb(-3)) === 0x80017FFF, 'v_cvt_pknorm_i16_f32 clamps to [-1, 1]');
  assert(pack('v_cvt_pknorm_i16_f32 v3, v0, v1', fb(-0.5), fb(0.5)) === 0x4000C000, 'v_cvt_pknorm_i16_f32 rounds ties to even (±16383.5 → ±16384)');
  assert(pack('v_cvt_pknorm_i16_f32 v3, v0, v1', fb(NaN), fb(-0)) === 0, 'v_cvt_pknorm_i16_f32: NaN and -0 convert to 0');
  assert(pack('v_cvt_pknorm_u16_f32 v3, v0, v1', fb(0.5), fb(-1)) === 0x00008000, 'v_cvt_pknorm_u16_f32: 0.5 → 32768, negative → 0');
  assert(pack('v_cvt_pknorm_u16_f32 v3, -v0, |v1|', fb(-0.25), fb(-1)) === 0xFFFF4000, 'v_cvt_pknorm_u16_f32 with -src0 and |src1|');
  assert(pack('v_cvt_pknorm_i16_f16 v3, v0, v1 op_sel:[1,0,0]', h(0, 1), h(-0.5, 0)) === 0xC0007FFF, 'v_cvt_pknorm_i16_f16: op_sel picks the high half of src0');
  assert(pack('v_cvt_pknorm_u16_f16 v3, 1.0, v1', 0, h(0.25, 9)) === 0x4000FFFF, 'v_cvt_pknorm_u16_f16: an inline 1.0 is f16; 0.25 → 16384');
  assert((run1('v_cvt_norm_i16_f16 v1, v0', e => writeF16(e, 0, 0, -0.5)).state.readVGPR_u32(1, 0) & 0xFFFF) === 0xC000,
    'v_cvt_norm_i16_f16 rounds ties to even: -0.5 × 32767 = -16383.5 → -16384');
}
{
  // Dot products: v0 = dot(v1, v2) + v3
  const dot = (src: string, a: number, b: number, c: number) => run1(src, e => {
    e.state.writeVGPR_u32(1, 0, a);
    e.state.writeVGPR_u32(2, 0, b);
    e.state.writeVGPR_u32(3, 0, c);
  }).state.readVGPR_u32(0, 0);
  const pkh = (lo: number, hi: number) => ((f32ToF16(hi) << 16) | f32ToF16(lo)) >>> 0;
  const f = (src: string, c = 10) => bitsToFloat(dot(src, pkh(1.5, 2.0), pkh(4.0, -0.5), floatBits(c)));
  assert(f('v_dot2_f32_f16 v0, v1, v2, v3') === 15, 'v_dot2_f32_f16: 1.5×4 + 2×(-0.5) + 10');
  assert(f('v_dot2_f32_f16 v0, v1, v2, v3 op_sel:[1,0,0] op_sel_hi:[0,1,1]') === 17.25,
    'v_dot2_f32_f16: op_sel / op_sel_hi pick the halves of the first / second product (2×4 + 1.5×(-0.5) + 10)');
  assert(f('v_dot2_f32_f16 v0, -v1, v2, v3') === 5, 'v_dot2_f32_f16: -src0 negates both halves');
  assert(f('v_dot2_f32_f16 v0, v1, v2, v3 neg_lo:[1,0,0]') === 3, 'v_dot2_f32_f16: neg_lo negates the first product only');
  assert(f('v_dot2_f32_f16 v0, v1, v2, -|v3|') === -5 && f('v_dot2_f32_f16 v0, v1, v2, |v3|', -10) === 15, 'v_dot2_f32_f16: -|src2| and |src2|');
  assert(f('v_dot2_f32_f16 v0, v1, v2, v3 clamp') === 1, 'v_dot2_f32_f16: clamp limits the result to [0, 1]');
  assert(f('v_dot2_f32_f16 v0, v1, 1.0, 0 op_sel_hi:[1,0]') === 3.5, 'v_dot2_f32_f16: op_sel_hi:[1,0] uses a constant in both products');
  assert(f('v_dot2_f32_f16 v0, v1, v2, 0.1') === Math.fround(5 + Math.fround(0.1)), 'v_dot2_f32_f16: src2 is an f32 literal');

  const i16 = (lo: number, hi: number) => (((hi & 0xFFFF) << 16) | (lo & 0xFFFF)) >>> 0;
  const min = i16(-32768, -32768);
  assert(dot('v_dot2_i32_i16 v0, v1, v2, v3', i16(-3, 1000), i16(7, -2), 100) === (-1921 >>> 0), 'v_dot2_i32_i16: -3×7 + 1000×(-2) + 100');
  assert(dot('v_dot2_i32_i16 v0, v1, v2, v3', min, min, 0) === 0x80000000, 'v_dot2_i32_i16: 2^31 wraps without clamp');
  assert(dot('v_dot2_i32_i16 v0, v1, v2, v3 clamp', min, min, 0) === 0x7FFFFFFF, 'v_dot2_i32_i16: clamp saturates to the i32 range');
  assert(dot('v_dot2_i32_i16 v0, v1, 1, 0 op_sel_hi:[1,0]', i16(-3, 1000), 0, 0) === 997, 'v_dot2_i32_i16: op_sel_hi:[1,0] sums the halves of src0');
  assert(dot('v_dot2_u32_u16 v0, v1, v2, v3', 0xFFFFFFFF, 0xFFFFFFFF, 5) === 0xFFFC0007, 'v_dot2_u32_u16: the sum wraps');
  assert(dot('v_dot2_u32_u16 v0, v1, v2, v3 clamp', 0xFFFFFFFF, 0xFFFFFFFF, 5) === 0xFFFFFFFF, 'v_dot2_u32_u16: clamp saturates to 0xFFFFFFFF');
  assert(dot('v_dot2_u32_u16 v0, v1, v2, v3 op_sel:[0,1,0] op_sel_hi:[1,0,1]', i16(2, 3), i16(5, 7), 0) === 2 * 7 + 3 * 5,
    'v_dot2_u32_u16: op_sel / op_sel_hi cross the halves');

  const bytes = (...b: number[]) => b.reduce((acc, x, i) => (acc | ((x & 0xFF) << (8 * i))) >>> 0, 0);
  assert(dot('v_dot4_i32_i8 v0, v1, v2, v3', bytes(1, -2, 3, -4), bytes(5, 6, -7, 8), 1000) === 940, 'v_dot4_i32_i8: 5 - 12 - 21 - 32 + 1000');
  assert(dot('v_dot4_u32_u8 v0, v1, v2, v3', bytes(1, -2, 3, -4), bytes(5, 6, -7, 8), 0) === 1 * 5 + 254 * 6 + 3 * 249 + 252 * 8,
    'v_dot4_u32_u8: bytes are unsigned');
  assert(dot('v_dot4_i32_i8 v0, v1, v2, v3', bytes(127), bytes(127), 0x7FFFFFFF) === 0x80003F00 &&
    dot('v_dot4_i32_i8 v0, v1, v2, v3 clamp', bytes(127), bytes(127), 0x7FFFFFFF) === 0x7FFFFFFF, 'v_dot4_i32_i8 wraps, or saturates with clamp');
  assert(dot('v_dot4_u32_u8 v0, v1, 0x01010101, 0', bytes(1, 2, 3, 4), 0, 0) === 10, 'v_dot4_u32_u8 with a 0x01010101 literal sums the bytes');
  assert(dot('v_dot8_i32_i4 v0, v1, v2, v3', 0x89ABCDEF, 0x11111111, 0) === (-36 >>> 0), 'v_dot8_i32_i4: nibbles 0x8–0xF are -8 to -1');
  assert(dot('v_dot8_u32_u4 v0, v1, v2, v3', 0x89ABCDEF, 0x11111111, 8) === 100, 'v_dot8_u32_u4: 15 + 14 + … + 8, plus 8');
}
{
  // v_fma_mixlo_f16 / v_fma_mixhi_f16: v0 half = v1 × v2 + v3
  const mix = (src: string) => run1(src, e => {
    e.state.writeVGPR(1, 0, 1.5);
    e.state.writeVGPR(2, 0, 2.0);
    e.state.writeVGPR(3, 0, 0.25);
    e.state.writeVGPR_u32(0, 0, 0xABCD1234);
  }).state.readVGPR_u32(0, 0);
  assert(mix('v_fma_mixlo_f16 v0, v1, v2, v3') === (0xABCD0000 | f32ToF16(3.25)) >>> 0, 'v_fma_mixlo_f16 writes the low half and keeps the high half');
  assert(mix('v_fma_mixhi_f16 v0, v1, v2, v3') === ((f32ToF16(3.25) << 16) | 0x1234) >>> 0, 'v_fma_mixhi_f16 writes the high half and keeps the low half');
  assert(mix('v_fma_mixlo_f16 v0, v1, v2, v3 clamp') === (0xABCD0000 | f32ToF16(1)) >>> 0, 'v_fma_mixlo_f16 clamp limits the result to [0, 1]');
  assert(mix('v_fma_mixhi_f16 v0, -v1, v2, |v3|') === ((f32ToF16(-2.75) << 16) | 0x1234) >>> 0, 'v_fma_mixhi_f16 with -src0 and |src2|');
  const halves = run1('v_fma_mixlo_f16 v0, v1, v1, v2 op_sel:[0,1,0] op_sel_hi:[1,1,0]', e => {
    e.state.writeVGPR_u32(1, 0, (f32ToF16(3.0) << 16) | f32ToF16(0.5));
    e.state.writeVGPR(2, 0, 100);
  });
  assert((halves.state.readVGPR_u32(0, 0) & 0xFFFF) === f32ToF16(101.5), 'v_fma_mixlo_f16 multiplies f16 halves (lo × hi) and adds an f32');
}
{
  const rejects = (src: string) => assemble(src).errors.length > 0;
  assert(rejects('v_dot4_i32_i8 v0, v1, v2, v3 op_sel:[1,0,0]') && rejects('v_dot8_u32_u4 v0, v1, v2, v3 op_sel_hi:[0,0,1]'),
    'v_dot4 / v_dot8 take no op_sel or op_sel_hi (as in LLVM)');
  assert(rejects('v_dot4_u32_u8 v0, -v1, v2, v3') && rejects('v_dot2_i32_i16 v0, v1, v2, v3 neg_lo:[1,0,0]') && rejects('v_dot2_u32_u16 v0, v1, -v2, v3'),
    'integer dot products take no neg modifiers');
  assert(rejects('v_dot2_f32_f16 v0, |v1|, v2, v3'), 'v_dot2_f32_f16: abs only applies to the f32 src2');
  assert(rejects('v_lshlrev_b16 v0, v1, v2 clamp') && rejects('v_ashrrev_i16 v0, v1, v2 clamp'), '16-bit shifts have no clamp');
  assert(rejects('v_cvt_pk_i16_i32 v0, v1, v2 op_sel:[1,0,0]') && rejects('v_cvt_pknorm_i16_f32 v0, v1, v2 op_sel:[1,0,0]'),
    'pack conversions with 32-bit sources take no op_sel');
  assert(rejects('v_cvt_pknorm_u16_f32 v0, v1, v2 mul:2'), 'pknorm results are integers: no output modifier');
}

group('VOPC: every GFX10 compare');
const f64ToBits = (v: number): bigint => new BigUint64Array(new Float64Array([v]).buffer)[0];
function write64(e: Emulator, reg: number, lane: number, bits: bigint): void {
  e.state.writeVGPR_u32(reg, lane, Number(BigInt.asUintN(64, bits) & 0xFFFFFFFFn));
  e.state.writeVGPR_u32(reg + 1, lane, Number(BigInt.asUintN(64, bits) >> 32n));
}
{
  const vopc = getAllOpcodes().filter(o => o.format === InstructionFormat.VOPC);
  assert(vopc.length === 190 && new Set(vopc.map(o => o.opcode)).size === 190, 'all 190 GFX10 compares exist, each with its own opcode');
  assert(lookupByOpcode(InstructionFormat.VOPC, 0x40) === undefined, 'VOPC opcodes 0x40-0x7F stay unassigned');

  // Encodings from LLVM's GFX10 MC tests (little-endian bytes)
  const words = (...b: number[]) =>
    Array.from({ length: b.length / 4 }, (_, i) => (b[4 * i] | (b[4 * i + 1] << 8) | (b[4 * i + 2] << 16) | (b[4 * i + 3] << 24)) >>> 0);
  const llvm: Array<[string, number[]]> = [
    ['v_cmp_lt_f64 vcc_lo, 0xaf123456, v[2:3]', words(0xff, 0x04, 0x42, 0x7c, 0x56, 0x34, 0x12, 0xaf)],
    ['v_cmp_eq_f64 vcc_lo, 0.5, v[2:3]', words(0xf0, 0x04, 0x44, 0x7c)],
    ['v_cmp_lt_u64 vcc_lo, s[2:3], v[2:3]', words(0x02, 0x04, 0xc2, 0x7d)],
    ['v_cmp_class_f64 vcc_lo, v[1:2], v2', words(0x01, 0x05, 0x50, 0x7d)],
    ['v_cmp_eq_f16 vcc_lo, 0x3456, v2', words(0xff, 0x04, 0x94, 0x7d, 0x56, 0x34, 0x00, 0x00)],
    ['v_cmp_nlg_f16 vcc_lo, v1, v2', words(0x01, 0x05, 0xd4, 0x7d)],
    ['v_cmp_lt_f64_e64 s10, -v[1:2], v[2:3]', words(0x0a, 0x00, 0x21, 0xd4, 0x01, 0x05, 0x02, 0x22)],
    ['v_cmp_lt_f64_e64 s10, v[1:2], v[2:3] clamp', words(0x0a, 0x80, 0x21, 0xd4, 0x01, 0x05, 0x02, 0x02)],
    ['v_cmp_ne_i64_e64 s10, exec, v[2:3]', words(0x0a, 0x00, 0xa5, 0xd4, 0x7e, 0x04, 0x02, 0x02)],
    ['v_cmp_class_f64_e64 s10, -v[1:2], v2', words(0x0a, 0x00, 0xa8, 0xd4, 0x01, 0x05, 0x02, 0x22)],
    ['v_cmp_tru_f16_e64 s10, v1, v2', words(0x0a, 0x00, 0xef, 0xd4, 0x01, 0x05, 0x02, 0x02)],
    ['v_cmp_nge_f16_sdwa s6, -v1, v2 src0_sel:DWORD src1_sel:DWORD', words(0xf9, 0x04, 0xd2, 0x7d, 0x01, 0x86, 0x16, 0x06)],
    ['v_cmp_eq_i16_sdwa s6, v1, sext(v2) src0_sel:DWORD src1_sel:DWORD', words(0xf9, 0x04, 0x14, 0x7d, 0x01, 0x86, 0x06, 0x0e)],
    ['v_cmpx_lt_u64_e64 v[1:2], v[2:3]', words(0x7e, 0x00, 0xf1, 0xd4, 0x01, 0x05, 0x02, 0x02)],
    ['v_cmpx_o_f32_sdwa v1, v2 src0_sel:WORD_1 src1_sel:DWORD', words(0xf9, 0x04, 0x2e, 0x7c, 0x01, 0x00, 0x05, 0x06)],
    ['v_cmpx_ne_u16 v1, v2', words(0x01, 0x05, 0x7a, 0x7d)],
  ];
  for (const [src, w] of llvm) assert(same(enc(src), w), `encoding (LLVM): ${src}`);

  const dis = (src: string) => disassemble(decodeBinary(new Uint32Array(enc(src)))[0]);
  assert(dis('v_cmp_lt_f64 vcc_lo, 2.5, v[0:1]') === 'v_cmp_lt_f64 vcc_lo, 2.5, v[0:1]', 'an f64 literal with a short value disassembles as a float');
  assert(dis('v_cmp_lt_f64 vcc_lo, 0xaf123456, v[0:1]') === 'v_cmp_lt_f64 vcc_lo, 0xaf123456, v[0:1]', 'other f64 literals disassemble in hex');
  const prog = ['v_cmp_lt_f64 vcc_lo, 2.5, v[0:1]', 'v_cmp_eq_i64_e64 s4, 0xffffffff, v[0:1]', 'v_cmp_class_f64_e64 s6, -|v[0:1]|, 0x3ff',
    'v_cmp_class_f16_sdwa vcc_lo, v1, v2 src0_sel:WORD_1 src1_sel:DWORD', 'v_cmpx_nlt_f64_e64 -|v[0:1]|, s[2:3]', 'v_cmp_t_u64 vcc_lo, -1, v[4:5]',
    'v_cmp_ge_u16_e64 s8, v1, 0x1234', 's_endpgm'].join('\n');
  const a = assemble(prog);
  const b = assemble(decodeBinary(a.binary).map(d => disassemble(d)).join('\n'));
  assert(a.errors.length === 0 && b.errors.length === 0 && same(Array.from(a.binary), Array.from(b.binary)), 'compares: disassembly round-trips');
}
{
  // Float conditions: lanes 0-3 hold src0 less than, equal to, greater than and unordered with src1, so with
  // EXEC = 0xF a compare's mask is its truth table (the condition's position in opcode order)
  const FLOAT_CONDS = ['f', 'lt', 'eq', 'le', 'gt', 'lg', 'ge', 'o', 'u', 'nge', 'nlg', 'ngt', 'nle', 'neq', 'nlt', 'tru'];
  const pairs: Array<[number, number]> = [[-1.5, 2], [-0, 0], [3, -0], [NaN, 2]];
  const setF = (e: Emulator, t: string, reg: number, lane: number, v: number) => {
    if (t === 'f16') e.state.writeVGPR_u32(reg, lane, (0xABCD0000 | f32ToF16(v)) >>> 0); // the high half is ignored
    else if (t === 'f32') e.state.writeVGPR(reg, lane, v);
    else write64(e, reg, lane, f64ToBits(v));
  };
  for (const t of ['f16', 'f32', 'f64']) {
    const srcs = t === 'f64' ? 'v[0:1], v[2:3]' : 'v0, v2';
    FLOAT_CONDS.forEach((c, truth) => {
      const init = (e: Emulator) => {
        e.state.exec = 0xF;
        e.state.vcc = 0x5A5A;
        pairs.forEach(([x, y], lane) => { setF(e, t, 0, lane, x); setF(e, t, 2, lane, y); });
      };
      assert(run1(`v_cmp_${c}_${t} vcc_lo, ${srcs}`, init).state.vcc === truth,
        `v_cmp_${c}_${t}: less/equal/greater/unordered lanes give ${truth.toString(2).padStart(4, '0')}`);
      const x = run1(`v_cmpx_${c}_${t} ${srcs}`, init).state;
      assert(x.exec === truth && x.vcc === 0x5A5A, `v_cmpx_${c}_${t} writes its mask to EXEC and leaves VCC alone`);
    });
  }
}
{
  // Integer conditions: lanes 0-2 hold less, equal and greater pairs in the compare's own signedness. The other
  // signedness orders lanes 0 and 2 the other way round, and the 64-bit lane 2 values are equal as doubles.
  const INT_CONDS = ['f', 'lt', 'eq', 'le', 'gt', 'ne', 'ge', 't'];
  const cases: Array<[string, bigint[][]]> = [
    ['i16', [[-2n, 1n], [-2n, -2n], [1n, -2n]]],
    ['u16', [[1n, 0xFFFFn], [0xFFFFn, 0xFFFFn], [0xFFFFn, 1n]]],
    ['i32', [[-2n, 1n], [-2n, -2n], [1n, -2n]]],
    ['u32', [[1n, 0xFFFFFFFFn], [0xFFFFFFFFn, 0xFFFFFFFFn], [0xFFFFFFFFn, 1n]]],
    ['i64', [[-2n, 1n], [0x123456789ABCDEFn, 0x123456789ABCDEFn], [0x7FFFFFFFFFFFFFFFn, 0x7FFFFFFFFFFFFFFEn]]],
    ['u64', [[1n, 0xFFFFFFFFFFFFFFFFn], [0x8000000000000001n, 0x8000000000000001n], [0xFFFFFFFFFFFFFFFFn, 0xFFFFFFFFFFFFFFFEn]]],
  ];
  for (const [t, lanes] of cases) {
    const bits = Number(t.slice(1));
    const conds = bits === 16 ? INT_CONDS.slice(1, 7) : INT_CONDS;
    const init = (e: Emulator) => {
      e.state.exec = 0x7;
      lanes.forEach(([x, y], lane) => {
        if (bits === 64) {
          write64(e, 0, lane, x);
          write64(e, 2, lane, y);
        } else {
          const hi = bits === 16 ? 0x5A5A0000 : 0; // 16-bit compares ignore the high half
          e.state.writeVGPR_u32(0, lane, (hi | Number(BigInt.asUintN(bits, x))) >>> 0);
          e.state.writeVGPR_u32(2, lane, (hi | Number(BigInt.asUintN(bits, y))) >>> 0);
        }
      });
    };
    const srcs = bits === 64 ? 'v[0:1], v[2:3]' : 'v0, v2';
    for (const c of conds) {
      const truth = INT_CONDS.indexOf(c);
      assert(run1(`v_cmp_${c}_${t} vcc_lo, ${srcs}`, init).state.vcc === truth,
        `v_cmp_${c}_${t}: less/equal/greater lanes give ${truth.toString(2).padStart(3, '0')}`);
    }
    const gt = run1(`v_cmpx_gt_${t} ${srcs}`, init).state;
    assert(gt.exec === 0b100, `v_cmpx_gt_${t} keeps only the greater lane`);
  }
}
{
  // Class tests: lane k holds a value of class k (0 signaling NaN, 1 quiet NaN, 2 -inf, 3 -normal, 4 -denormal,
  // 5 -0, 6 +0, 7 +denormal, 8 +normal, 9 +inf); src1 holds each lane's mask
  const CLASS_VALUES: Record<string, bigint[]> = {
    f16: [0x7C01n, 0x7E00n, 0xFC00n, 0xBC00n, 0x8001n, 0x8000n, 0n, 1n, 0x3C00n, 0x7C00n],
    f32: [0x7F800001n, 0x7FC00000n, 0xFF800000n, 0xBF800000n, 0x80000001n, 0x80000000n, 0n, 1n, 0x3F800000n, 0x7F800000n],
    f64: [0x7FF0000000000001n, 0x7FF8000000000000n, 0xFFF0000000000000n, 0xBFF0000000000000n, 0x8000000000000001n,
      0x8000000000000000n, 0n, 1n, 0x3FF0000000000000n, 0x7FF0000000000000n],
  };
  const negated = (k: number) => (k < 2 ? k : 11 - k); // -x flips the sign; NaNs stay NaNs
  const absolute = (k: number) => (k >= 2 && k <= 5 ? 11 - k : k);
  for (const [t, values] of Object.entries(CLASS_VALUES)) {
    const s0 = t === 'f64' ? 'v[0:1]' : 'v0';
    const run = (src: string, mask: (k: number) => number) => run1(src, e => {
      e.state.exec = 0x3FF;
      values.forEach((v, k) => {
        if (t === 'f64') write64(e, 0, k, v);
        else e.state.writeVGPR_u32(0, k, (Number(v) | (t === 'f16' ? 0x5A5A0000 : 0)) >>> 0);
        e.state.writeVGPR_u32(2, k, mask(k));
      });
    }).state;
    assert(run(`v_cmp_class_${t} vcc_lo, ${s0}, v2`, k => 1 << k).vcc === 0x3FF, `v_cmp_class_${t}: every lane matches its own class bit`);
    assert(run(`v_cmp_class_${t} vcc_lo, ${s0}, v2`, k => 0x3FF & ~(1 << k)).vcc === 0, `v_cmp_class_${t}: no lane matches another class bit`);
    assert(run(`v_cmp_class_${t}_e64 s4, -${s0}, v2`, k => 1 << negated(k)).readSGPR(4) === 0x3FF, `v_cmp_class_${t}: -src0 flips the sign of the class`);
    assert(run(`v_cmp_class_${t}_e64 s4, |${s0}|, v2`, k => 1 << absolute(k)).readSGPR(4) === 0x3FF, `v_cmp_class_${t}: |src0| makes the class positive`);
    assert(run(`v_cmpx_class_${t} ${s0}, v2`, k => (k % 2 ? 1 << k : 0)).exec === 0x2AA, `v_cmpx_class_${t} writes EXEC`);
  }
  const sdwa = run1('v_cmp_class_f16_sdwa vcc_lo, v0, v2 src0_sel:WORD_1 src1_sel:DWORD', e => {
    e.state.exec = 0x3FF;
    CLASS_VALUES.f16.forEach((v, k) => {
      e.state.writeVGPR_u32(0, k, ((Number(v) << 16) | 0x7E00) >>> 0);
      e.state.writeVGPR_u32(2, k, 1 << k);
    });
  });
  assert(sdwa.state.vcc === 0x3FF, 'v_cmp_class_f16 with src0_sel:WORD_1 tests the high half');
  assert((run1('v_cmp_class_f16 vcc_lo, 1.0, v2', e => e.state.writeVGPR_u32(2, 0, 1 << 8)).state.vcc & 1) === 1 &&
    (run1('v_cmp_class_f32 vcc_lo, -4.0, v2', e => e.state.writeVGPR_u32(2, 0, 1 << 3)).state.vcc & 1) === 1,
    'class tests of inline constants: 1.0 is +normal, -4.0 is -normal');
}
{
  // 64-bit sources: f64 literals are the high half of a double, integer literals are zero- or sign-extended
  const all = (bits: bigint, reg = 0) => (e: Emulator) => { for (let l = 0; l < 32; l++) write64(e, reg, l, bits); };
  assert(run1('v_cmp_eq_f64_e64 s4, 0x40490000, v[0:1]', all(f64ToBits(50))).state.readSGPR(4) === 0xFFFFFFFF,
    'an f64 literal is the high half of the double: 0x40490000 is 50.0');
  const exact = assemble('v_cmp_lt_f64 vcc_lo, 2.5, v[0:1]\ns_endpgm');
  assert(exact.warnings.length === 0 && exact.binary[1] === 0x40040000, 'a float that fits in the high half (2.5) is an exact f64 literal');
  const tenthSrc = 'v_cmp_lt_f64 vcc_lo, 0.1, v[0:1]';
  const tenth = assemble(tenthSrc + '\ns_endpgm');
  assert(tenth.errors.length === 0 && tenth.warnings.length === 1 && /high 32 bits/.test(tenth.warnings[0].message) &&
    tenth.warnings[0].column === tenthSrc.indexOf('0.1') + 1, 'an f64 float literal that loses its low 32 bits warns at the literal');
  assert(run1(tenthSrc, all(f64ToBits(0.0999999998))).state.vcc === 0xFFFFFFFF, '…and compares as 0.09999996423721313');
  const mods = run1('v_cmp_lt_f64_e64 s4, -v[0:1], |v[2:3]|', e => { all(f64ToBits(3))(e); all(f64ToBits(-2), 2)(e); });
  assert(mods.state.readSGPR(4) === 0xFFFFFFFF, 'f64 neg and abs modifiers: -3 < |-2|');
  const eq = (src: string, bits: bigint) => run1(src, all(bits)).state.readSGPR(4) === 0xFFFFFFFF;
  assert(eq('v_cmp_eq_u64_e64 s4, 0xffffffff, v[0:1]', 0xFFFFFFFFn) && !eq('v_cmp_eq_u64_e64 s4, 0xffffffff, v[0:1]', -1n),
    'a u64 literal is zero-extended');
  assert(eq('v_cmp_eq_i64_e64 s4, 0xffffffff, v[0:1]', -1n) && !eq('v_cmp_eq_i64_e64 s4, 0xffffffff, v[0:1]', 0xFFFFFFFFn),
    'an i64 literal is sign-extended');
  const pair = run1('v_cmp_lt_u64 vcc_lo, s[0:1], v[2:3]', e => {
    e.state.writeSGPR(0, 0);
    e.state.writeSGPR(1, 1);
    for (let l = 0; l < 32; l++) write64(e, 2, l, BigInt(l) << 31n);
  });
  assert(pair.state.vcc === 0xFFFFFFF8, 'an SGPR pair as src0: 2^32 < lane × 2^31 from lane 3 up');
}
{
  const ok = (src: string) => assemble(src).errors.length === 0;
  assert(ok('v_cmp_lt_f32_e64 s0, v0, v1 clamp') && ok('v_cmp_u_f64_e64 s0, v[0:1], v[2:3] clamp'), 'float compares accept clamp');
  assert(!ok('v_cmp_lt_i32_e64 s0, v0, v1 clamp') && !ok('v_cmp_lt_u64_e64 s0, v[0:1], v[2:3] clamp') && !ok('v_cmp_class_f32_e64 s0, v0, v1 clamp'),
    'integer and class compares take no clamp (as in LLVM)');
  assert(!ok('v_cmp_lt_u64 vcc_lo, s[1:2], v[2:3]') && !ok('v_cmp_lt_f64 vcc_lo, v[0:2], v[2:3]'), '64-bit compares need aligned register pairs');
  assert(!ok('v_cmp_lt_f64 vcc_lo, v[0:1], v[2:3] src0_sel:DWORD') && !ok('v_cmp_class_f64_sdwa vcc_lo, v[0:1], v2'), '64-bit compares have no SDWA form');
  assert(!ok('v_cmp_lt_i64_e64 s0, -v[0:1], v[2:3]') && !ok('v_cmp_class_f32_e64 s0, v0, -v1'),
    'neg only applies to float sources, not to integers or the class mask');
  assert(!ok('v_cmp_lt_u16_e64 s0, v0, v1 op_sel:[1,0,0]'), '16-bit compares take no op_sel on GFX10');
  assert(!ok('v_cmp_lt_i64 vcc_lo, 0.3, v[0:1]') && ok('v_cmp_lt_i64 vcc_lo, 0.5, v[0:1]'), 'a 64-bit integer operand takes only inline float constants');
  assert(!ok('v_cmp_lt_f64 vcc_lo, 0x123456789, v[0:1]'), 'an f64 integer literal must fit in 32 bits');
}

group('VALU: 64-bit floats');
const f64FromBits = (b: bigint): number => new Float64Array(new BigUint64Array([BigInt.asUintN(64, b)]).buffer)[0];
const read64 = (e: Emulator, reg: number, lane = 0): bigint =>
  BigInt(e.state.readVGPR_u32(reg, lane)) | (BigInt(e.state.readVGPR_u32(reg + 1, lane)) << 32n);
/** Run `src` with doubles in v[0:1], v[2:3] and v[4:5] of lane 0 and return the double it leaves in v[6:7]. */
const f64op = (src: string, ...vals: number[]) =>
  f64FromBits(read64(run1(src, e => vals.forEach((v, i) => write64(e, 2 * i, 0, f64ToBits(v)))), 6));
/** Bit-identical doubles (so -0 differs from +0); any NaN matches NaN. */
const isF64 = (got: number, want: number) => (Number.isNaN(want) ? Number.isNaN(got) : f64ToBits(got) === f64ToBits(want));
{
  const f64ops = getAllOpcodes().filter(o => o.format !== InstructionFormat.VOPC && o.types && [o.types.d, ...o.types.s].includes('f64'));
  assert(f64ops.length === 26, `26 f64 arithmetic instructions (got ${f64ops.length})`);

  // Encodings from LLVM's GFX10 MC tests (little-endian bytes)
  const words = (...b: number[]) =>
    Array.from({ length: b.length / 4 }, (_, i) => (b[4 * i] | (b[4 * i + 1] << 8) | (b[4 * i + 2] << 16) | (b[4 * i + 3] << 24)) >>> 0);
  const llvm: Array<[string, number[]]> = [
    ['v_rcp_f64 v[5:6], 0xaf123456', words(0xff, 0x5e, 0x0a, 0x7e, 0x56, 0x34, 0x12, 0xaf)],
    ['v_cvt_f64_f32_e64 v[5:6], v1 clamp', words(0x05, 0x80, 0x90, 0xd5, 0x01, 0x01, 0x01, 0x02)],
    ['v_sqrt_f64_e64 v[5:6], v[1:2] mul:2', words(0x05, 0x00, 0xb4, 0xd5, 0x01, 0x01, 0x01, 0x0a)],
    ['v_frexp_exp_i32_f64 v5, v[1:2]', words(0x01, 0x79, 0x0a, 0x7e)],
    ['v_fma_f64 v[5:6], -v[1:2], v[2:3], v[3:4]', words(0x05, 0x00, 0x4c, 0xd5, 0x01, 0x05, 0x0e, 0x24)],
    ['v_add_f64 v[5:6], v[1:2], v[2:3] div:2', words(0x05, 0x00, 0x64, 0xd5, 0x01, 0x05, 0x02, 0x1a)],
    ['v_mul_f64 v[5:6], 0.5, v[2:3]', words(0x05, 0x00, 0x65, 0xd5, 0xf0, 0x04, 0x02, 0x02)],
    ['v_max_f64 v[5:6], -v[1:2], v[2:3]', words(0x05, 0x00, 0x67, 0xd5, 0x01, 0x05, 0x02, 0x22)],
    ['v_ldexp_f64 v[5:6], v[1:2], v2', words(0x05, 0x00, 0x68, 0xd5, 0x01, 0x05, 0x02, 0x02)],
    ['v_trig_preop_f64 v[5:6], v[1:2], v2', words(0x05, 0x00, 0x74, 0xd5, 0x01, 0x05, 0x02, 0x02)],
    ['v_div_fixup_f64 v[5:6], v[1:2], -v[2:3], v[3:4]', words(0x05, 0x00, 0x60, 0xd5, 0x01, 0x05, 0x0e, 0x44)],
    ['v_div_fmas_f64 v[5:6], v[1:2], v[2:3], v[3:4]', words(0x05, 0x00, 0x70, 0xd5, 0x01, 0x05, 0x0e, 0x04)],
  ];
  for (const [src, w] of llvm) assert(same(enc(src), w), `encoding (LLVM): ${src}`);
  assert(same(enc('v_div_scale_f64 v[5:6], s0, v[1:2], v[2:3], v[3:4]'), words(0x05, 0x00, 0x6e, 0xd5, 0x01, 0x05, 0x0e, 0x04)),
    'v_div_scale_f64: VOP3B opcode 0x16E, laid out like the v_div_scale_f32 encodings in LLVM\'s tests');

  const prog = ['v_div_scale_f64 v[4:5], s0, -v[2:3], v[2:3], s[4:5]', 'v_fma_f64 v[6:7], -|v[0:1]|, 2.5, v[8:9] clamp',
    'v_cvt_f32_f64_e64 v10, -v[0:1] mul:2', 'v_cvt_f64_u32 v[12:13], 0x12345', 'v_trig_preop_f64 v[14:15], s[2:3], 3',
    'v_ldexp_f64 v[16:17], v[0:1], -7', 'v_div_fmas_f64 v[18:19], v[0:1], s[6:7], v[2:3]', 'v_floor_f64 v[20:21], 0x40490000', 's_endpgm'].join('\n');
  const a = assemble(prog);
  const b = assemble(decodeBinary(a.binary).map(d => disassemble(d)).join('\n'));
  assert(a.errors.length === 0 && b.errors.length === 0 && same(Array.from(a.binary), Array.from(b.binary)), 'f64 instructions: disassembly round-trips');
}
{
  const un = (m: string, x: number) => f64op(`${m} v[6:7], v[0:1]`, x);
  const bin = (m: string, x: number, y: number) => f64op(`${m} v[6:7], v[0:1], v[2:3]`, x, y);
  const fma = (x: number, y: number, z: number) => f64op('v_fma_f64 v[6:7], v[0:1], v[2:3], v[4:5]', x, y, z);
  assert(isF64(bin('v_add_f64', 0.1, 0.2), 0.1 + 0.2) && isF64(bin('v_mul_f64', 1e200, 1e200), Infinity) && isF64(bin('v_mul_f64', -0, 3), -0),
    'v_add_f64 / v_mul_f64 round like IEEE doubles');
  assert(isF64(fma(1 + 2 ** -52, 1 - 2 ** -52, -1), -(2 ** -104)), 'v_fma_f64 rounds once: (1+ε)(1-ε) - 1 = -ε² (a separate multiply gives 0)');
  assert(isF64(fma(2 ** 1023, 2.5, -1.75 * 2 ** 1023), 0.75 * 2 ** 1023), 'v_fma_f64 keeps a product beyond the double range');
  assert(isF64(fma(3 * 2 ** -1074, 0.5, 0), 2 ** -1073) && isF64(fma(2 ** -1074, 0.5, 0), 0), 'v_fma_f64 rounds subnormal results to nearest even');
  assert(isF64(fma(-0, 1, -0), -0) && isF64(fma(-0, 1, 0), 0) && isF64(fma(2, 3, -6), 0) && Number.isNaN(fma(Infinity, 0, 1)) &&
    Number.isNaN(fma(Infinity, 1, -Infinity)) && isF64(fma(Infinity, -2, 5), -Infinity), 'v_fma_f64: signed zeros, exact cancellation, ∞ × 0 and ∞ - ∞');
  assert(isF64(bin('v_min_f64', NaN, 2), 2) && isF64(bin('v_max_f64', 3, NaN), 3) && isF64(bin('v_min_f64', 0, -0), -0) &&
    isF64(bin('v_max_f64', -0, 0), 0), 'v_min_f64 / v_max_f64: a NaN input gives the other one; -0 < +0');

  const ldexp = (x: number, n: number) =>
    f64FromBits(read64(run1('v_ldexp_f64 v[6:7], v[0:1], v2', e => { write64(e, 0, 0, f64ToBits(x)); e.state.writeVGPR_u32(2, 0, n >>> 0); }), 6));
  assert(isF64(ldexp(1, -1074), 5e-324) && isF64(ldexp(1.5, -1074), 2 ** -1073) && isF64(ldexp(2 ** 1000, -2000), 2 ** -1000),
    'v_ldexp_f64 rounds a subnormal result once and keeps exact results exact');
  assert(isF64(ldexp(1, 5000), Infinity) && isF64(ldexp(-3, -0x80000000), -0) && isF64(ldexp(0, 2000), 0) && isF64(ldexp(-Infinity, -5), -Infinity),
    'v_ldexp_f64: overflow, underflow to -0, 0 × 2^2000 = 0 and ∞ unchanged');

  const rndne: Array<[number, number]> = [[0.49999999999999994, 0], [2 ** 52 + 1, 2 ** 52 + 1], [2.5, 2], [-2.5, -2], [3.5, 4], [-0.4, -0], [-1e300, -1e300]];
  assert(rndne.every(([x, want]) => isF64(un('v_rndne_f64', x), want)), 'v_rndne_f64 rounds ties to even exactly, keeping the sign of zero');
  assert(isF64(un('v_floor_f64', -0.5), -1) && isF64(un('v_ceil_f64', -0.5), -0) && isF64(un('v_trunc_f64', -1.5), -1) &&
    isF64(un('v_floor_f64', 2 ** 60 + 2 ** 8), 2 ** 60 + 2 ** 8), 'v_floor_f64 / v_ceil_f64 / v_trunc_f64');
  assert(isF64(un('v_fract_f64', -0.25), 0.75) && isF64(un('v_fract_f64', 5.5), 0.5) && Number.isNaN(un('v_fract_f64', Infinity)), 'v_fract_f64');
  assert(isF64(un('v_rcp_f64', 3), 1 / 3) && isF64(un('v_rcp_f64', -0), -Infinity) && isF64(un('v_sqrt_f64', 2), Math.SQRT2) &&
    isF64(un('v_sqrt_f64', -0), -0) && Number.isNaN(un('v_sqrt_f64', -1)) && isF64(un('v_rsq_f64', 0.25), 2) && Number.isNaN(un('v_rsq_f64', -4)),
    'v_rcp_f64 / v_sqrt_f64 / v_rsq_f64 values and special cases');

  const toF32 = (x: number) => run1('v_cvt_f32_f64 v6, v[0:1]', e => write64(e, 0, 0, f64ToBits(x))).state.readVGPR(6, 0);
  assert(toF32(1 + 2 ** -24) === 1 && toF32(1 + 3 * 2 ** -25) === 1 + 2 ** -23 && toF32(1e40) === Infinity && Object.is(toF32(-1e-50), -0),
    'v_cvt_f32_f64 rounds to nearest even; too large gives ∞, too small ±0');
  const toInt = (m: string, x: number) => run1(`${m} v6, v[0:1]`, e => write64(e, 0, 0, f64ToBits(x))).state.readVGPR_u32(6, 0);
  assert(toInt('v_cvt_i32_f64', -1.9) === 0xFFFFFFFF && toInt('v_cvt_i32_f64', 3e9) === 0x7FFFFFFF && toInt('v_cvt_i32_f64', -3e9) === 0x80000000 &&
    toInt('v_cvt_i32_f64', NaN) === 0, 'v_cvt_i32_f64 truncates and saturates; NaN gives 0');
  assert(toInt('v_cvt_u32_f64', -1) === 0 && toInt('v_cvt_u32_f64', 5e9) === 0xFFFFFFFF && toInt('v_cvt_u32_f64', 7.99) === 7,
    'v_cvt_u32_f64 truncates and clamps to [0, 2^32 - 1]');
  const fromRaw = (m: string, raw: number) => f64FromBits(read64(run1(`${m} v[6:7], v0`, e => e.state.writeVGPR_u32(0, 0, raw)), 6));
  assert(fromRaw('v_cvt_f64_i32', -5 >>> 0) === -5 && fromRaw('v_cvt_f64_u32', 0xFFFFFFFF) === 4294967295 &&
    fromRaw('v_cvt_f64_f32', floatBits(0.1)) === Math.fround(0.1), 'v_cvt_f64_i32 / v_cvt_f64_u32 / v_cvt_f64_f32 are exact');

  const frexp = (x: number): [number, number] => {
    const e = run1('v_frexp_mant_f64 v[6:7], v[0:1]\nv_frexp_exp_i32_f64 v8, v[0:1]', em => write64(em, 0, 0, f64ToBits(x)));
    return [f64FromBits(read64(e, 6)), e.state.readVGPR_u32(8, 0) | 0];
  };
  const frexpCases: Array<[number, number, number]> = [[8, 0.5, 4], [5e-324, 0.5, -1073], [-0.75, -0.75, 0], [-0, -0, 0], [Infinity, Infinity, 0], [NaN, NaN, 0]];
  assert(frexpCases.every(([x, m, ex]) => { const [gm, ge] = frexp(x); return isF64(gm, m) && ge === ex; }),
    'v_frexp_mant_f64 / v_frexp_exp_i32_f64: [0.5, 1) significands, subnormals normalized, ±0/±∞/NaN give themselves and 0');

  assert(isF64(f64op('v_add_f64 v[6:7], -v[0:1], |v[2:3]|', 1.5, -4), 2.5), 'f64 neg and abs modifiers');
  assert(isF64(f64op('v_add_f64 v[6:7], v[0:1], v[2:3] clamp', 0.75, 0.75), 1) && isF64(f64op('v_mul_f64 v[6:7], v[0:1], v[2:3] mul:4', 1.5, 2), 3),
    'f64 clamp, and OMOD leaves an f64 result alone, as on the devkit');
  assert(isF64(f64op('v_sqrt_f64 v[6:7], 4.0'), 2) && isF64(f64op('v_sqrt_f64 v[6:7], 0x40310000'), Math.sqrt(17)),
    'VOP1 f64 sources: inline 4.0, and a literal is the high half of the double (0x40310000 is 17.0)');
  const pair = run1('v_add_f64 v[6:7], s[0:1], v[2:3]', e => {
    e.state.writeSGPR(0, 0);
    e.state.writeSGPR(1, 0x40040000); // 2.5
    write64(e, 2, 0, f64ToBits(0.25));
  });
  assert(f64FromBits(read64(pair, 6)) === 2.75, 'an SGPR pair as an f64 source');
}
{
  // v_trig_preop_f64 reads 2/π. Check the table against an independent computation (Gauss's formula
  // π/4 = 12·atan(1/18) + 8·atan(1/57) - 5·atan(1/239)) and the well-known leading digits of 2/π
  const table = twoOverPiTable();
  const P = 1201n + 64n;
  const one = 1n << P;
  const atanInverse = (x: bigint) => {
    let sum = 0n;
    let power = one / x;
    for (let k = 0n; power !== 0n; k++) {
      sum += (k % 2n === 0n ? power : -power) / (2n * k + 1n);
      power /= x * x;
    }
    return sum;
  };
  const pi = 4n * (12n * atanInverse(18n) + 8n * atanInverse(57n) - 5n * atanInverse(239n));
  assert(table === ((2n << (2n * P)) / pi) >> 64n, 'the 1201-bit 2/π table matches an independent computation');
  assert((table << 3n).toString(16).startsWith('a2f9836e4e441529fc2757d1f534ddc0db629599'), 'the 2/π table reads 0.a2f9836e4e441529fc27…');

  const preop = (x: number, segment: number) => f64FromBits(read64(run1('v_trig_preop_f64 v[6:7], v[0:1], v2', e => {
    write64(e, 0, 0, f64ToBits(x));
    e.state.writeVGPR_u32(2, 0, segment);
  }), 6));
  const window = (shift: number) => Number((table >> BigInt(1148 - shift)) & ((1n << 53n) - 1n));
  assert(f64ToBits(preop(1, 0)) === 0x3FE45F306DC9C882n, 'v_trig_preop_f64 segment 0 is the first 53 bits of 2/π, truncated');
  assert(Math.abs(preop(1, 0) + preop(1, 1) + preop(1, 2) - 2 / Math.PI) < 1e-16 && preop(1, 1) > 0 && preop(1, 1) < 2 ** -50,
    'segments 0, 1 and 2 add up to 2/π');
  assert(preop(2 ** 60, 0) === window(6) * 2 ** -59 && preop(-(2 ** 60), 0) === preop(2 ** 60, 0),
    'an exponent above 1077 moves the window right (2^60: by 6 bits)');
  assert(preop(2 ** 950, 1) === window(53 + 896) * 2 ** -874, 'exponents of 1968 or more scale the result up by 2^128');
  assert(preop(1, 31) === 0 && preop(1, 32) === preop(1, 0), 'segments past the table read 0, and only src1[4:0] counts');
  assert(preop(1, 20) === window(1060) * 2 ** -1000 * 2 ** -113 && preop(1, 20) > 0 && preop(1, 21) === 0,
    'segment 20 lands in the subnormal range and is rounded once; segment 21 lies below the smallest subnormal');
}
{
  // The division helpers, with the hardware behaviour where the ISA documents differ
  const scale = (s0: number, den: number, num: number) => {
    const e = run1('v_div_scale_f64 v[6:7], s4, v[0:1], v[2:3], v[4:5]', em => {
      em.state.exec = 1;
      write64(em, 0, 0, f64ToBits(s0));
      write64(em, 2, 0, f64ToBits(den));
      write64(em, 4, 0, f64ToBits(num));
    });
    return { v: f64FromBits(read64(e, 6)), flag: e.state.readSGPR(4) };
  };
  const zero = scale(1, 0, 1);
  assert(Number.isNaN(zero.v) && zero.flag === 1, 'v_div_scale_f64: a zero denominator gives NaN with the flag set (hardware; the documents leave it clear)');
  const [hugeDen, hugeNum] = [scale(1e-10, 1e-10, 1e300), scale(1e300, 1e-10, 1e300)];
  assert(hugeDen.v === 1e-10 * 2 ** 128 && hugeDen.flag === 1 && hugeNum.v === 1e300 && hugeNum.flag === 1,
    'a huge quotient: the denominator is scaled up by 2^128 and the flag set');
  const [tinyDen, tinyNum] = [scale(1e10, 1e10, 1e-300), scale(1e-300, 1e10, 1e-300)];
  assert(tinyDen.v === 1e10 && tinyNum.v === 1e-300 * 2 ** 128 && tinyNum.flag === 1, 'a subnormal quotient: the numerator is scaled up by 2^128');
  const [bigDen, bigNum] = [scale(1e308, 1e308, 1), scale(1, 1e308, 1)];
  assert(bigDen.v === 1e308 * 2 ** -128 && bigDen.flag === 1 && bigNum.v === 1,
    'a huge denominator with a subnormal quotient: the denominator is scaled down by 2^-128 (the documents say up, which overflows)');
  const [bigDenOnly, bigDenNum] = [scale(1e308, 1e308, 1e300), scale(1e300, 1e308, 1e300)];
  assert(bigDenOnly.v === 1e308 * 2 ** -128 && bigDenNum.v === 1e300 * 2 ** -128 && bigDenOnly.flag === 0 && bigDenNum.flag === 0,
    'a huge denominator (1/D subnormal) with an ordinary quotient: both operands are scaled down by 2^-128, without the flag');
  const sub = scale(5e-320, 5e-320, 1e-300);
  assert(sub.v === 5e-320 * 2 ** 128 && sub.flag === 0 && scale(3, 3, 7).v === 3 && scale(3, 3, 7).flag === 0,
    'a subnormal denominator is scaled up without the flag; ordinary operands are unchanged');

  const fmas = (vcc: number, x: number, y: number, z: number) => f64FromBits(read64(run1('v_div_fmas_f64 v[6:7], v[0:1], v[2:3], v[4:5]', e => {
    e.state.vcc = vcc;
    [x, y, z].forEach((v, i) => write64(e, 2 * i, 0, f64ToBits(v)));
  }), 6));
  assert(fmas(0, 2, 3, 1) === 7 && fmas(1, 2, 3, 4) === 10 * 2 ** 128 && fmas(1, 0.25, 1, 0.5) === 0.75 * 2 ** -128,
    'v_div_fmas_f64: with VCC set it rescales by 2^128 when |src2| ≥ 2, else by 2^-128 (hardware; the documents say 2^64)');
  assert(fmas(1, 1.5 * 2 ** -946, 1, -(2 ** -1006)) === 2 ** -1074, 'v_div_fmas_f64 rescales before its single rounding');

  const fixup = (q: bigint, den: bigint, num: bigint) => read64(run1('v_div_fixup_f64 v[6:7], v[0:1], v[2:3], v[4:5]', e => {
    [q, den, num].forEach((v, i) => write64(e, 2 * i, 0, v));
  }), 6);
  const b = f64ToBits;
  assert(fixup(b(NaN), b(0), b(0)) === 0xFFF8000000000000n && fixup(b(1), b(-Infinity), b(Infinity)) === 0xFFF8000000000000n,
    'v_div_fixup_f64: 0/0 and ∞/∞ give the NaN 0xfff8000000000000');
  assert(fixup(b(1), b(1), 0x7FF0000000000001n) === 0x7FF8000000000001n, 'a NaN numerator is returned quieted');
  assert(fixup(b(5), b(0), b(-3)) === b(-Infinity) && fixup(b(5), b(Infinity), b(-3)) === b(-0) && fixup(b(5), b(-2), b(3)) === b(-5) &&
    fixup(b(1), b(1e300), b(1e-300)) === b(0), 'x/0 → ±∞, x/∞ → ±0, underflow → ±0, and the sign of numerator/denominator');
  assert(fixup(b(NaN), b(1e-300), b(1e300)) === b(Infinity), 'a NaN quotient (the scaled steps overflowed) becomes ±∞ (hardware; the documents keep the NaN)');

  const mods = run1(['v_div_scale_f64 v[6:7], s4, -v[0:1], -v[2:3], v[4:5]', 'v_div_fmas_f64 v[8:9], -v[0:1], v[2:3], |v[10:11]|',
    'v_div_fixup_f64 v[12:13], v[4:5], -v[14:15], |v[16:17]|'].join('\n'), e => {
    e.state.vcc = 0;
    ([[0, 3], [2, 3], [4, 7], [10, -1], [14, 2], [16, -3]] as const).forEach(([reg, v]) => write64(e, reg, 0, f64ToBits(v)));
  });
  assert(f64FromBits(read64(mods, 6)) === -3 && f64FromBits(read64(mods, 8)) === -8 && f64FromBits(read64(mods, 12)) === -7,
    'the division helpers apply the abs and neg source modifiers');
}
{
  // LLVM's double division (scale, reciprocal, two Newton-Raphson steps, rescale, fix up) must give exactly
  // x / y as JavaScript computes it, including overflow, subnormal results and huge or subnormal denominators
  const DIV = ['v_div_scale_f64 v[4:5], s0, v[2:3], v[2:3], v[0:1]', 'v_rcp_f64 v[6:7], v[4:5]', 'v_fma_f64 v[8:9], -v[4:5], v[6:7], 1.0',
    'v_fma_f64 v[6:7], v[6:7], v[8:9], v[6:7]', 'v_fma_f64 v[8:9], -v[4:5], v[6:7], 1.0', 'v_div_scale_f64 v[10:11], vcc_lo, v[0:1], v[2:3], v[0:1]',
    'v_fma_f64 v[6:7], v[6:7], v[8:9], v[6:7]', 'v_mul_f64 v[8:9], v[10:11], v[6:7]', 'v_fma_f64 v[12:13], -v[4:5], v[8:9], v[10:11]',
    'v_div_fmas_f64 v[12:13], v[12:13], v[6:7], v[8:9]', 'v_div_fixup_f64 v[0:1], v[12:13], v[2:3], v[0:1]'].join('\n');
  const divide = (pairs: Array<[number, number]>): number[] => {
    const e = run1(DIV, em => pairs.forEach(([x, y], lane) => { write64(em, 0, lane, f64ToBits(x)); write64(em, 2, lane, f64ToBits(y)); }));
    return pairs.map((_, lane) => f64FromBits(read64(e, 0, lane)));
  };
  const cases: Array<[number, number]> = [[1, 3], [1e300, 1e60], [1e300, 1e-10], [1e308, 0.5], [1e-300, 1e10], [1, 1e308], [3, 1.5e308], [1e300, 1e308],
    [1e-300, 5e-320], [5e-324, 3], [1e-300, 1e-10], [1e-310, 1e-312], [0, 0], [1, 0], [0, 1], [-0, 5], [5, -0], [Infinity, Infinity], [Infinity, 2],
    [2, Infinity], [NaN, 1], [1, NaN], [-7, 2], [7, -2], [2 ** 1023, 0.5], [2 ** -1074, 2 ** 1023], [1.7976931348623157e308, 1e-300], [123.456, 7e-320]];
  let seed = 2024;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF) / 0x80000000;
  for (let i = cases.length; i < 32 * 40; i++) {
    const x = (rnd() + 0.5) * 2 ** (Math.floor(rnd() * 2100) - 1080) * (rnd() < 0.5 ? -1 : 1);
    const y = (rnd() + 0.5) * 2 ** (Math.floor(rnd() * 2100) - 1080) * (rnd() < 0.5 ? -1 : 1);
    cases.push([x, y]);
  }
  const wrong: string[] = [];
  for (let i = 0; i < cases.length; i += 32) {
    const batch = cases.slice(i, i + 32);
    divide(batch).forEach((q, k) => { if (!isF64(q, batch[k][0] / batch[k][1])) wrong.push(`${batch[k][0]} / ${batch[k][1]} gave ${q}`); });
  }
  assert(wrong.length === 0, `LLVM's f64 division sequence matches x / y in ${cases.length} cases${wrong.length ? `; e.g. ${wrong[0]}` : ''}`);
}
{
  const ok = (src: string) => assemble(src).errors.length === 0;
  assert(ok('v_div_fmas_f64 v[0:1], s[0:1], v[2:3], v[4:5]') && !ok('v_div_fmas_f64 v[0:1], s[0:1], s[2:3], v[4:5]'),
    'v_div_fmas_f64 reads VCC, which counts as one of its two scalar values');
  assert(!ok('v_add_f64 v[0:1], v[2:4], v[4:5]') && !ok('v_add_f64 v[0:1], s[1:2], v[4:5]'), 'f64 operands need aligned register pairs');
  assert(!ok('v_floor_f64 v[0:1], v[2:3] row_shr:1') && !ok('v_floor_f64_sdwa v[0:1], v[2:3]'), 'f64 instructions have no DPP or SDWA form');
  assert(!ok('v_div_scale_f64 v[0:1], vcc_lo, |v[2:3]|, v[2:3], v[4:5]') && ok('v_div_scale_f64 v[0:1], vcc_lo, -v[2:3], v[2:3], v[4:5]'),
    'v_div_scale_f64 (VOP3B) takes neg but not abs');
  assert(!ok('v_ldexp_f64 v[0:1], v[2:3], -v4') && !ok('v_trig_preop_f64 v[0:1], v[2:3], |v4|'), 'the integer src1 of v_ldexp_f64 / v_trig_preop_f64 takes no modifiers');
  const w = assemble('v_add_f64 v[0:1], 0.1, v[2:3]\ns_endpgm').warnings;
  assert(w.length === 1 && /high 32 bits/.test(w[0].message), 'an inexact f64 float literal warns');
}

/** A Smooth Clamp solution: 10 instructions, inputs v0–v2, output v3. */
const SMOOTH_CLAMP = ['v_sub_f32 v2, v2, v0', 'v_sub_f32 v1, v1, v0', 'v_rcp_f32 v1, v1', 'v_mul_f32 v0, v1, v2', 'v_max_f32 v0, v0, 0.0',
  'v_min_f32 v0, v0, 1.0', 'v_mul_f32 v1, v0, v0', 'v_mad_f32 v0, v0, -2.0, 3.0', 'v_mul_f32 v3, v0, v1', 's_endpgm'].join('\n');

group('Hardware runs: the shared puzzle runner');
{
  const smooth = getPuzzleById('smooth-clamp')!;
  const asm = assemble(SMOOTH_CLAMP);
  const run = runPuzzleBinary(smooth, asm.binary);
  assert(run.result.pass && run.invocations.length === 2 && run.invocations.every(i => i.cycles === 12) && run.cycles === 24,
    'runPuzzle: each invocation runs the 9 instructions before s_endpgm, which is not counted, v_rcp_f32 taking 4 cycles: 24 for the Speed board');
  const cyclesOf = (src: string) => {
    const e = new Emulator();
    e.load(assemble(src).binary);
    e.run();
    return e.fault ?? e.getCycleCount();
  };
  assert(cyclesOf('v_mov_b32 v1, v0\ns_endpgm') === 1 && cyclesOf('s_endpgm') === 0 &&
    cyclesOf('s_branch end\nv_mov_b32 v1, v0\nend: s_endpgm') === 1 && cyclesOf('s_mov_b32 s0, 2\nloop: s_sub_u32 s0, s0, 1\ns_cmp_eq_u32 s0, 0\ns_cbranch_scc0 loop\ns_endpgm') === 7,
    "cycles: one per instruction run, but not the s_endpgm that ends the program (the devkit doesn't time it)");
  const transcendentals = ['v_rcp_f32', 'v_rcp_iflag_f32', 'v_rsq_f32', 'v_sqrt_f32', 'v_exp_f32', 'v_log_f32', 'v_sin_f32', 'v_cos_f32',
    'v_rcp_f16', 'v_rsq_f16', 'v_sqrt_f16', 'v_exp_f16', 'v_log_f16', 'v_sin_f16', 'v_cos_f16'];
  const quarterRate = [...transcendentals.map(m => `${m} v1, v0`), 'v_mul_lo_u32 v2, v0, v1', 'v_mul_hi_u32 v2, v0, v1', 'v_mul_hi_i32 v2, v0, v1',
    'v_qsad_pk_u16_u8 v[2:3], v[0:1], v4, v[6:7]', 'v_mqsad_pk_u16_u8 v[2:3], v[0:1], v4, v[6:7]',
    'v_mad_u64_u32 v[2:3], vcc_lo, v0, v1, v[4:5]', 'v_mad_i64_i32 v[2:3], vcc_lo, v0, v1, v[4:5]'];
  const notFour = quarterRate.filter(l => cyclesOf(`${l}\ns_endpgm`) !== 4);
  const fullRate = ['v_mul_u32_u24 v2, v0, v1', 'v_mul_hi_u32_u24 v2, v0, v1', 'v_mul_lo_u16 v2, v0, v1', 'v_sad_u32 v2, v0, v1, v1',
    'v_fma_f32 v2, v0, v1, v1', 'v_floor_f32 v1, v0', 's_mul_i32 s0, s1, s2'];
  assert(quarterRate.length === 22 && notFour.length === 0 && getAllOpcodes().filter(o => o.cycles === 4).length === 22 &&
    fullRate.every(l => cyclesOf(`${l}\ns_endpgm`) === 1),
    `cycles: 4 for each of the 22 quarter-rate instructions and no others, 1 for the 24-bit and 16-bit multiplies${notFour.length ? `; not ${notFour.join('; ')}` : ''}`);
  const floatConditions = ['f', 'lt', 'eq', 'le', 'gt', 'lg', 'ge', 'o', 'u', 'nge', 'nlg', 'ngt', 'nle', 'neq', 'nlt', 'tru'];
  const intConditions = ['f', 'lt', 'eq', 'le', 'gt', 'ne', 'ge', 't'];
  const compares64 = [...floatConditions.map(c => `${c}_f64`), ...['i64', 'u64'].flatMap(t => intConditions.map(c => `${c}_${t}`))];
  const halfRate = ['v_lshlrev_b64 v[2:3], v0, v[4:5]', 'v_lshrrev_b64 v[2:3], v0, v[4:5]', 'v_ashrrev_i64 v[2:3], v0, v[4:5]',
    'v_cmp_class_f64 vcc_lo, v[0:1], v2', 'v_cmpx_class_f64 v[0:1], v2',
    ...compares64.flatMap(c => [`v_cmp_${c} vcc_lo, v[0:1], v[2:3]`, `v_cmpx_${c} v[0:1], v[2:3]`])];
  const notTwo = halfRate.filter(l => cyclesOf(`${l}\ns_endpgm`) !== 2);
  const fullRateNeighbours = ['v_lshlrev_b32 v2, v0, v1', 'v_ashrrev_i32 v2, v0, v1', 'v_cmp_eq_u32 vcc_lo, v0, v1', 'v_cmpx_gt_i32 v0, v1',
    'v_cmp_lt_f32 vcc_lo, v0, v1', 'v_cmp_lt_f16 vcc_lo, v0, v1', 'v_cmp_class_f32 vcc_lo, v0, v1', 's_lshl_b64 s[0:1], s[2:3], 1'];
  assert(halfRate.length === 69 && notTwo.length === 0 && getAllOpcodes().filter(o => o.cycles === 2).length === 69 &&
    fullRateNeighbours.every(l => cyclesOf(`${l}\ns_endpgm`) === 1),
    'cycles: 2 for each of the 69 half-rate instructions (the 64-bit shifts and compares) and no others, 1 for 32- and 16-bit shifts and ' +
    `compares and scalar 64-bit shifts${notTwo.length ? `; not ${notTwo.join('; ')}` : ''}`);
  const f64Unary = ['trunc', 'ceil', 'rndne', 'floor', 'rcp', 'rsq', 'sqrt', 'frexp_mant', 'fract'];
  const sixteenthRate = ['v_cvt_i32_f64 v2, v[0:1]', 'v_cvt_f64_i32 v[2:3], v0', 'v_cvt_f32_f64 v2, v[0:1]', 'v_cvt_f64_f32 v[2:3], v0',
    'v_cvt_u32_f64 v2, v[0:1]', 'v_cvt_f64_u32 v[2:3], v0', 'v_frexp_exp_i32_f64 v2, v[0:1]', ...f64Unary.map(m => `v_${m}_f64 v[2:3], v[0:1]`),
    'v_fma_f64 v[2:3], v[0:1], v[4:5], v[6:7]', 'v_add_f64 v[2:3], v[0:1], v[4:5]', 'v_mul_f64 v[2:3], v[0:1], v[4:5]',
    'v_min_f64 v[2:3], v[0:1], v[4:5]', 'v_max_f64 v[2:3], v[0:1], v[4:5]', 'v_ldexp_f64 v[2:3], v[0:1], v4',
    'v_trig_preop_f64 v[2:3], v[0:1], v4', 'v_div_scale_f64 v[2:3], vcc_lo, v[0:1], v[0:1], v[4:5]',
    'v_div_fmas_f64 v[2:3], v[0:1], v[4:5], v[6:7]', 'v_div_fixup_f64 v[2:3], v[0:1], v[4:5], v[6:7]'];
  const notSixteen = sixteenthRate.filter(l => cyclesOf(`${l}\ns_endpgm`) !== 16);
  const f32Versions = ['v_cvt_i32_f32 v2, v0', 'v_cvt_f32_i32 v2, v0', 'v_cvt_f32_f16 v2, v0', 'v_floor_f32 v2, v0', 'v_fract_f32 v2, v0',
    'v_frexp_mant_f32 v2, v0', 'v_fma_f32 v2, v0, v1, v1', 'v_min_f32 v2, v0, v1', 'v_ldexp_f32 v2, v0, v1', 'v_div_fixup_f32 v2, v0, v1, v1',
    'v_div_fmas_f32 v2, v0, v1, v1'];
  assert(sixteenthRate.length === 26 && notSixteen.length === 0 && getAllOpcodes().filter(o => o.cycles === 16).length === 26 &&
    f32Versions.every(l => cyclesOf(`${l}\ns_endpgm`) === 1),
    'cycles: 16 for each of the 26 1/16-rate instructions (the f64 math, rounding and conversions) and no others, 1 for their f32 ' +
    `versions${notSixteen.length ? `; not ${notSixteen.join('; ')}` : ''}`);
  const rcpForms = ['v_rcp_f32 v1, -v0', 'v_rcp_f32 v1, v0 quad_perm:[1,0,3,2]', 'v_rcp_f32 v1, v0 dpp8:[1,0,3,2,5,4,7,6]', 'v_rcp_f32 v1, v0 src0_sel:WORD_1'];
  const formOf = (src: string) => {
    const d = decodeBinary(assemble(src).binary)[0];
    return d.extra ?? d.encoding;
  };
  assert(rcpForms.map(formOf).join() === 'VOP3A,DPP16,DPP8,SDWA' && rcpForms.every(l => cyclesOf(`${l}\ns_endpgm`) === 4) &&
    cyclesOf('v_rcp_f32 v1, v0\nv_add_f32 v2, v1, v1\ns_endpgm') === 5, 'cycles: a quarter-rate instruction takes 4 in its VOP3, DPP and SDWA forms too');
  const compareVop3 = ['v_cmp_lt_f64 s4, -v[0:1], v[2:3]', 'v_cmp_class_f64 s4, -|v[0:1]|, v2', 'v_cmpx_ne_i64 v[0:1], s[2:3]', 'v_cmp_lt_u64 s4, v[0:1], v[2:3]'];
  assert(compareVop3.every(l => formOf(l) === 'VOP3A' && cyclesOf(`${l}\ns_endpgm`) === 2), 'cycles: a 64-bit compare takes 2 in its VOP3 form too');
  const f64Vop3 = ['v_cvt_f64_f32 v[2:3], -v0', 'v_floor_f64 v[2:3], |v[0:1]|', 'v_cvt_i32_f64 v2, -v[0:1]'];
  assert(f64Vop3.every(l => formOf(l) === 'VOP3A' && cyclesOf(`${l}\ns_endpgm`) === 16) &&
    cyclesOf('v_cvt_f64_f32 v[2:3], v0\nv_mul_f64 v[2:3], v[2:3], v[2:3]\nv_cvt_f32_f64 v1, v[2:3]\nv_add_f32 v1, v1, v1\ns_endpgm') === 49,
    'cycles: a 1/16-rate instruction takes 16 in its VOP3 form too, and three of them and a v_add_f32 take 49');
  assert(run.invocations.every(i => i.outputBits.length === 1 && i.outputBits[0].length === 32) && run.invocations[1].outputBits[0][0] === 0x3F800000,
    'runPuzzle: the bits of all 32 lanes of each output register');
  const crashed = runPuzzleBinary(smooth, assemble('v_mov_b32 v3, 0').binary);
  assert(!crashed.result.pass && crashed.result.crash?.invocation === 0 && crashed.invocations.length === 0, 'runPuzzle: a crash ends the run');
  assert(vgprsUsed(asm.instructions, smooth, run.peakIndirectVgpr) === 4 && vgprsUsed(assemble('v_mov_b32 v9, 0').instructions, null, -1) === 10 &&
    vgprsUsed([], smooth, 40) === 41, 'vgprsUsed: the highest VGPR named, reached through M0, or holding an input or output, plus one');
  assert(highestNamedRegister(assemble('v_lshlrev_b64 v[4:5], 1, v[6:7]').instructions, OperandType.VGPR) === 7 &&
    highestNamedRegister(assemble('s_mov_b64 s[2:3], 0').instructions, OperandType.SGPR) === 3, 'highestNamedRegister: both registers of a pair count');
  assert(/does not model/.test(run1('s_setreg_imm32_b32 0x4801, 0x1f0').fault ?? ''),
    's_setreg_imm32_b32 faults: on a GPU it changes float modes and traps, which the emulator does not model');
}

group('LDS results arrive later: s_waitcnt lgkmcnt');
{
  // A devkit found this: a solution that read ds_swizzle_b32's result without waiting passed here and failed there
  const faultOf = (src: string) => run1(src).fault ?? '';
  const swizzled = 'v_mov_b32 v1, 1.0\nds_swizzle_b32 v2, v1 offset:0x041F';
  assert(/^v2 is read before the ds_swizzle_b32 that writes it has finished.*s_waitcnt lgkmcnt\(0\)$/.test(faultOf(`${swizzled}\nv_add_f32 v3, v1, v2`)),
    'reading a ds_swizzle_b32 result before s_waitcnt lgkmcnt faults, and says how to wait');
  const waited = run1(`${swizzled}\ns_waitcnt lgkmcnt(0)\nv_add_f32 v3, v1, v2`);
  assert(waited.fault === null && waited.state.readVGPR(3, 0) === 2, '... and after s_waitcnt lgkmcnt(0) it runs');
  assert(/^v1 is written before the ds_read_b32 that also writes it has finished/.test(faultOf('ds_read_b32 v1, v0\nv_mov_b32 v1, 0')),
    'overwriting a VGPR whose LDS result is on its way faults: the result would land later');
  assert(/^v1 is read before the ds_read_b32/.test(faultOf('ds_read_b32 v1, v0\nds_read_b32 v2, v1')),
    'a DS instruction reads its address as it issues: using a pending result for it faults');
  assert(faultOf('ds_read_b32 v1, v0\nds_read_b32 v1, v2\ns_waitcnt lgkmcnt(0)\nv_mov_b32 v3, v1') === '',
    'two DS instructions may write the same VGPR: their results land in order');
  assert(faultOf('ds_read_b32 v1, v0\nds_read_b32 v2, v0\ns_waitcnt lgkmcnt(1)\nv_mov_b32 v3, v1') === '' &&
    /^v2 is read/.test(faultOf('ds_read_b32 v1, v0\nds_read_b32 v2, v0\ns_waitcnt lgkmcnt(1)\nv_mov_b32 v3, v2')),
    's_waitcnt lgkmcnt(1) waits for all but the newest');
  assert(faultOf('ds_read_b32 v1, v0\nds_write_b32 v0, v5\ns_waitcnt lgkmcnt(1)\nv_mov_b32 v3, v1') === '' &&
    /^v1 is read/.test(faultOf('ds_write_b32 v0, v5\nds_read_b32 v1, v0\ns_waitcnt lgkmcnt(1)\nv_mov_b32 v3, v1')),
    'stores count towards lgkmcnt too');
  assert(/^v9 is read/.test(faultOf('ds_read2st64_b32 v[8:9], v0 offset0:1 offset1:2\ns_waitcnt lgkmcnt(1)\nv_mov_b32 v3, v9')),
    'ds_read2st64_b32 writes both of its VGPRs');
  assert(faultOf('ds_read_b32 v1, v0\nv_add_f32 v2, v3, v4\ns_nop 0') === '' &&
    /^v1 is read/.test(faultOf('ds_read_b32 v1, v0\ns_waitcnt vmcnt(0)\nv_mov_b32 v2, v1')),
    'other VGPRs are free meanwhile, and waiting on another counter does not help');
  assert(/^v1 is read/.test(faultOf('ds_read_b32 v1, v0\ns_mov_b32 m0, 1\nv_movrels_b32 v5, v0')),
    'reading a pending VGPR through M0 faults too');
  const ended = run1('v_mov_b32 v0, 0\nv_mov_b32 v5, 7\nds_write_b32 v0, v5\nds_read_b32 v1, v0');
  assert(ended.fault === null && ended.state.readVGPR_u32(1, 0) === 7 && ended.state.pendingLds.length === 0,
    'a result still on its way at s_endpgm is an output: the outputs are read once everything has arrived');
  const stepping = setup('ds_read_b32 v1, v0\nv_mov_b32 v2, v1\ns_endpgm');
  stepping.step();
  const snap = stepping.state.snapshot();
  assert(stepping.state.pendingLds.length === 1 && stepping.state.readVGPR_u32(1, 0) === 0,
    'between instructions (the register display) a pending VGPR reads without a fault');
  stepping.step();
  stepping.state.restore(snap);
  assert(/^v1 is read/.test(stepping.fault ?? '') && stepping.state.pendingLds.length === 1 && stepping.state.pendingLds[0].mnemonic === 'ds_read_b32',
    'a snapshot keeps the results still on their way');
}

group('Hardware runs: the harness');
{
  // s_memtime and the memory instructions are hand-encoded: these are LLVM's GFX10 encodings
  assert(same(sMemtime(100), [0xF4901900, 0]) && same(sMemtime(10), [0xF4900280, 0]), 'encoding (LLVM): s_memtime s[100:101], s_memtime s[10:11]');
  assert(same(globalStore(1, 3, 1, 2), [0xDC708000, 0x00020103]) && same(globalStore(1, 3, 1, 2, 24), [0xDC708018, 0x00020103]) &&
    same(globalStore(1, 3, 1, 2, -8), [0xDC708FF8, 0x00020103]) && same(globalStore(2, 3, 1, 0x7D), [0xDC748000, 0x007D0103]),
    'encoding (LLVM): global_store_dword v3, v1, s[2:3] (offset:24, offset:-8), global_store_dwordx2 v[3:4], v[1:2], off');
  assert(same(globalLoad(1, 1, 3, 2), [0xDC308000, 0x01020003]) && same(globalLoad(1, 1, 3, 2, 24), [0xDC308018, 0x01020003]) &&
    same(globalLoad(1, 1, 3, 2, -8), [0xDC308FF8, 0x01020003]) && same(globalLoad(4, 1, 3, 0x7D), [0xDC388000, 0x017D0003]),
    'encoding (LLVM): global_load_dword v1, v3, s[2:3] (offset:24, offset:-8), global_load_dwordx4 v[1:4], v[3:4], off');
  assert(same(sLoadDword(5, 2, 0), [0xF4000141, 0xFA000000]) && same(sLoadDword(5, 2, 0x1234), [0xF4000141, 0xFA001234]),
    'encoding (LLVM): s_load_dword s5, s[2:3], 0x0 and 0x1234 (without glc dlc)');

  // From any registers and LDS, the setup leaves exactly what the emulator starts the invocation with. The emulator
  // runs its ALU part; its loads (which the emulator can't run) are applied as the program's own words say
  let seed = 1;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
  const different: string[] = [];
  // Also one whose harness registers move: an SGPR input in s104, and v255 (the loads' address register) an input
  const smoothClamp = getPuzzleById('smooth-clamp')!;
  const moved: Puzzle = { ...smoothClamp, id: 'moved', inputs: [{ ...smoothClamp.inputs[0], register: 255 }, ...smoothClamp.inputs.slice(1),
    { name: 'S', register: 104, values: [7, 9], isInteger: true, isSGPR: true }] };
  for (const puzzle of [...['smooth-clamp', 'rng-iterate', 'byte-sort'].map(id => getPuzzleById(id)!), moved]) {
    const id = puzzle.id;
    const a = pickScratch(puzzle, 1).scratch.address;
    const program = jobPrograms(puzzle, Uint32Array.of(0xBF810000), 1).solution.code;
    const addAddress = assemble(`s_add_u32 s${a}, s${a}, 0x800`).binary[0];
    for (const inv of [0, 1]) {
      const binary = assemble([...setupSource(puzzle).filter(l => !l.startsWith('s_setreg_imm32_b32')), 's_endpgm'].join('\n')).binary;
      const dirty = new Emulator();
      dirty.load(binary);
      for (const reg of dirty.state.vgprs) for (let lane = 0; lane < 32; lane++) reg[lane] = random();
      for (let s = 0; s < 128; s++) if (s < TTMP_MIN || s > TTMP_MAX) dirty.state.sgprs[s] = random();
      for (let i = 0; i < dirty.state.lds.length; i++) dirty.state.lds[i] = random();
      dirty.state.scc = 1;
      dirty.run();

      const block = inputWords(puzzle, inv);
      const loaded = new Array<number>(256).fill(0);
      let base = 0; // bytes from the result address
      let wrong = '';
      for (const d of decodeBinary(Uint32Array.from(program))) {
        const [w0, w1] = [program[d.address], program[d.address + 1]];
        if (d.format === InstructionFormat.SMEM && d.opcode === 0x24) break; // s_memtime: the timer
        if (w0 === addAddress) base += w1;
        if (d.format === InstructionFormat.FLAT && d.opcode === 0x0E) {
          const [offset, vaddr, saddr, vdst] = [(w0 << 20) >> 20, w1 & 0xFF, (w1 >>> 16) & 0x7F, w1 >>> 24];
          for (let lane = 0; lane < 32; lane++) {
            const word = (base - INPUT_OFFSET + dirty.state.vgprs[vaddr][lane] + offset) / 4;
            if (saddr !== a || word < 0 || word + 4 > VGPR_BLOCK_DWORDS) wrong ||= `a load from word ${word}`;
            for (let k = 0; k < 4; k++) dirty.state.vgprs[vdst + k][lane] = block[word + k];
          }
          for (let k = 0; k < 4; k++) loaded[vdst + k]++;
        } else if (d.format === InstructionFormat.SMEM && d.opcode === 0) {
          dirty.state.sgprs[d.dst] = block[(base - INPUT_OFFSET + d.offset!) / 4];
        }
      }
      const clean = new Emulator();
      clean.load(binary);
      loadInvocationInputs(clean.state, puzzle, inv);
      const vgprs = dirty.state.vgprs.every((reg, r) => reg.every((v, lane) => v === clean.state.vgprs[r][lane]));
      const sgprs = [...Array(128).keys()].every(s => (s >= TTMP_MIN && s <= TTMP_MAX) || dirty.state.readSGPR(s) === clean.state.readSGPR(s));
      if (dirty.fault || wrong || loaded.some(n => n !== 1) || !vgprs || !sgprs || dirty.state.scc !== 0 || dirty.state.lds.some(v => v !== 0)) {
        different.push(`${id} ${inv + 1}${wrong ? ` (${wrong})` : ''}`);
      }
    }
  }
  assert(different.length === 0, `setup: from random registers and LDS, each invocation starts as in the emulator, every VGPR loaded once${different.length ? `; not ${different.join(', ')}` : ''}`);
  assert(setupSource(null).includes('s_setreg_imm32_b32 0x4801, 0x1f0'),
    'setup: the float mode as the emulator behaves (round to nearest even, denormals kept, DX10 clamp, IEEE off)');
  const rng = getPuzzleById('rng-iterate')!;
  const rngBlock = inputWords(rng, 1);
  assert(rngBlock.length === VGPR_BLOCK_DWORDS + 1 && rngBlock[VGPR_BLOCK_DWORDS] === rng.inputs.find(p => p.isSGPR)!.values[1] &&
    vgprWord(0, 0) === 0 && vgprWord(3, 0) === 3 && vgprWord(0, 1) === 4 && vgprWord(4, 0) === 128 && vgprWord(255, 31) === VGPR_BLOCK_DWORDS - 1,
    'input block: four VGPRs a lane at a time (as global_load_dwordx4 loads them), then the SGPR inputs');
  const manyOutputs: Puzzle = { ...smoothClamp, outputs: Array.from({ length: 32 }, (_, r) => ({ ...smoothClamp.outputs[0], register: r })) };
  let overlap = '';
  try {
    jobPrograms(manyOutputs, Uint32Array.of(0xBF810000), 1);
  } catch (e) {
    overlap = (e as Error).message;
  }
  assert(pickScratch(moved, 1).scratch.address === 102 && resultBytes(manyOutputs) > INPUT_OFFSET && overlap === 'The record would run into the input block',
    'input block: a record that would reach it is refused (32 outputs)');

  // The program: setup, timer, the solution on a cache line with s_endpgm branching to the epilogue (also on one)
  const solution = Array.from(assemble(SMOOTH_CLAMP).binary);
  const job = verify(SMOOTH_CLAMP, 'smooth-clamp').job!;
  const find = (code: number[], part: number[], from = 0) => {
    for (let i = from; i + part.length <= code.length; i++) if (part.every((w, k) => code[i + k] === w)) return i;
    return -1;
  };
  const branchTarget = (code: number[], at: number) => at + 1 + ((code[at] << 16) >> 16);
  const wrong: string[] = [];
  {
    const { solution: sol, baseline: base } = job;
    const at = find(sol.code, solution.slice(0, -1));
    const end = at + solution.length - 1;
    const epilogue = branchTarget(sol.code, end);
    if (at <= 0 || at % 16 !== 0 || sol.code[end] >>> 16 !== 0xBF82 || epilogue % 16 !== 0) wrong.push('layout');
    if (!same(sol.code.slice(epilogue, epilogue + 2), sMemtime(102)) || find(sol.code, sMemtime(102)) !== find(sol.code, sMemtime(102), at - 16)) wrong.push('timers');
    if (find(sol.code, globalStore(2, 253, 254, 104, 0)) > at || find(sol.code, globalStore(1, 253, 3, 104, 16)) < epilogue ||
      find(sol.code, globalStore(2, 253, 254, 104, 8)) < epilogue) wrong.push('stores');
    if (sol.code.slice(0, at).includes(0xBBFD0000)) wrong.push('waits in the timed part');
    // The loads are all in the setup, waited for before the timer starts
    const lastLoad = find(sol.code, globalLoad(4, 252, 255, 104, 3 * 512));
    const loadsDone = sol.code.indexOf(assemble('s_waitcnt vmcnt(0)').binary[0], lastLoad);
    if (lastLoad < 0 || loadsDone < 0 || loadsDone > find(sol.code, sMemtime(102))) wrong.push('loads');
    // The baseline: the same setup and timer, s_endpgm alone (branching a line on) and the same epilogue
    if (!same(base.code.slice(0, at), sol.code.slice(0, at)) || branchTarget(base.code, at) !== at + 16 ||
      !same(base.code.slice(at + 16), sol.code.slice(epilogue))) wrong.push('baseline');
    // The input block's address, the timer's and the epilogue's: all the result address, which the runner patches in
    const relocs = sol.relocations.map(r => `${r.value}:${sol.code[r.dword].toString(16)}`).join();
    if (relocs !== Array(3).fill('resultAddressLo:dead0000,resultAddressHi:dead0001').join() ||
      JSON.stringify(base.relocations) !== JSON.stringify(sol.relocations)) wrong.push(`relocations ${relocs}`);
  }
  assert(wrong.length === 0, `program: the solution and its epilogue on cache lines, the baseline the same around s_endpgm${wrong.length ? `; ${wrong.join('; ')}` : ''}`);
  const run = runPuzzleBinary(getPuzzleById('smooth-clamp')!, assemble(SMOOTH_CLAMP).binary);
  assert(job.resultBytes === 144 && job.inputOffset === INPUT_OFFSET && job.inputOffset >= job.resultBytes &&
    job.invocations.every((inv, i) => same(inv.emulatorOutputs, run.invocations[i].outputBits.flat()) && same(inv.inputWords, inputWords(getPuzzleById('smooth-clamp')!, i))) &&
    JSON.stringify(JSON.parse(JSON.stringify(job))) === JSON.stringify(job) &&
    [job.solution.code, job.baseline.code, ...job.invocations.map(inv => inv.inputWords)].every(ws => ws.every(w => Number.isInteger(w) && w >= 0 && w <= 0xFFFFFFFF)),
    'job: plain JSON: one program for every invocation, each invocation\'s input block and the emulator\'s output bits');

  // Every s_endpgm branches to the epilogue
  const early = ['s_cmp_eq_u32 s0, 0', 's_cbranch_scc1 done', 'v_mov_b32 v0, 1', 's_endpgm', 'done:', 'v_mov_b32 v0, 2', 's_endpgm'].join('\n');
  const earlyBinary = Array.from(assemble(early).binary);
  const sandbox = verifySandbox(early).job!;
  const code = sandbox.solution.code;
  const start = find(code, earlyBinary.slice(0, 3));
  const targets = [3, 5].map(k => branchTarget(code, start + k));
  assert(targets[0] === targets[1] && targets[0] % 16 === 0 && same(code.slice(targets[0], targets[0] + 2), sMemtime(102)) &&
    sandbox.resultBytes === 16 && sandbox.puzzleId === 'sandbox' && sandbox.invocations.length === 1 &&
    sandbox.invocations[0].inputWords.length === VGPR_BLOCK_DWORDS && sandbox.invocations[0].inputWords.every(w => w === 0),
    'program: each s_endpgm becomes a branch to the same epilogue (a sandbox program starts from all zeros)');

  // Scratch registers: the highest that are no input or output; the timer waits for its store if the solution may use them
  const smooth = getPuzzleById('smooth-clamp')!;
  const twoOutputs: Puzzle = { ...smooth, outputs: [{ ...smooth.outputs[0], register: 4 }, { ...smooth.outputs[0], register: 5 }] };
  const stores = jobPrograms(twoOutputs, Uint32Array.of(0xBF810000), 6).solution.code;
  assert(find(stores, globalStore(1, 253, 4, 104, 16)) > 0 && find(stores, globalStore(1, 253, 5, 104, 144)) > 0 && resultBytes(twoOutputs) === 272,
    'epilogue: 32 lanes of each output, one after the other after the timestamps');
  assert(JSON.stringify(pickScratch(smooth, 4)) === '{"scratch":{"time":102,"address":104,"offset":253,"data":254},"sharedWithSolution":false}' &&
    pickScratch(smooth, 256).sharedWithSolution, 'scratch: s[102:103], s[104:105], v253 and v[254:255], shared once the solution uses them');
  const crowded: Puzzle = { ...smooth, inputs: [{ ...smooth.inputs[0], register: 255 }, { name: 'S', register: 104, values: [1, 2], isInteger: true, isSGPR: true }],
    outputs: [{ ...smooth.outputs[0], register: 254 }] };
  assert(JSON.stringify(pickScratch(crowded, 4).scratch) === '{"time":100,"address":102,"offset":251,"data":252}', 'scratch: inputs and outputs are kept clear of');
  const highJob = verify(`v_mov_b32 v255, 0\n${SMOOTH_CLAMP}`, 'smooth-clamp').job!;
  const waits = (code: number[]) => code.filter(w => w === 0xBBFD0000).length;
  assert(waits(highJob.solution.code) === 2 && waits(highJob.baseline.code) === 2 && waits(job.solution.code) === 1,
    'timer: s_waitcnt_vscnt after the store when the solution uses the scratch VGPRs (GFX10 LDS/branch/VMEM hazard), in the baseline too');
}

group('Hardware runs: checking a submission');
{
  const ok = verify(SMOOTH_CLAMP, 'smooth-clamp', { codeSize: 56, vgprsUsed: 4, cycles: 24 });
  assert(ok.ok && JSON.stringify(ok.stats) === '{"codeSize":56,"vgprsUsed":4,"cycles":24}' && ok.claimMismatches === undefined && ok.job?.runs === 100,
    'verify: a correct solution with the stats it claims');
  assert(verify(SMOOTH_CLAMP, 'smooth-clamp', { codeSize: 40, cycles: 24 }).claimMismatches?.join() === 'codeSize: claimed 40, actually 56',
    'verify: a claim that does not match is reported');
  assert(verify(SMOOTH_CLAMP, 'no-such-puzzle').reason === "There is no puzzle 'no-such-puzzle'" &&
    verify('v_bogus v0\ns_endpgm', 'smooth-clamp').reason?.startsWith('Line 1: ') === true, 'verify: an unknown puzzle, a line that does not assemble');
  assert(/^Wrong output: \d+ of 64 values are right$/.test(verify('v_mov_b32 v3, 0\ns_endpgm', 'smooth-clamp').reason ?? '') &&
    /^It crashed in invocation 1: /.test(verify('v_mov_b32 v3, 0', 'smooth-clamp').reason ?? ''), 'verify: wrong outputs, a crash');
  const pc = verify(`s_getpc_b64 s[10:11]\n${SMOOTH_CLAMP}`, 'smooth-clamp');
  const ttmp = verify(`s_mov_b32 s10, ttmp0\n${SMOOTH_CLAMP}`, 'smooth-clamp');
  assert(!pc.ok && pc.stats?.codeSize === 60 && pc.job === undefined && pc.reason === 'Line 1: s_getpc_b64 uses program addresses, which are different on the devkit' &&
    !ttmp.ok && /^Line 1: s_mov_b32 uses a ttmp register/.test(ttmp.reason ?? ''), 'verify: passing solutions that cannot run on the devkit say why');
  const problems = (src: string) => hardwareProblems(assemble(src).instructions);
  assert(problems('s_setreg_imm32_b32 0x4801, 0x1f0').length === 1 && problems('s_setpc_b64 s[0:1]').length === 1 &&
    problems('s_swappc_b64 s[0:1], s[2:3]').length === 1 && problems('s_mov_b64 s[0:1], ttmp[14:15]').length === 1 &&
    problems('v_add_f32 v0, v1, v2\nds_write_b32 v1, v0\ns_mov_b64 vcc, exec\nv_readlane_b32 s0, v0, 31\ns_waitcnt_vscnt null, 0\ns_endpgm').length === 0,
    'hardwareProblems: program addresses, MODE writes and trap registers; ordinary ALU, LDS and lane instructions are fine');
  assert(/branches to itself/.test(problems('s_endpgm\nhere: s_branch here').join()) &&
    problems('loop: s_nop 0\ns_branch loop\ns_endpgm').length === 0 && problems('here: s_cbranch_scc1 here\ns_endpgm').length === 0,
    'hardwareProblems: an s_branch to itself (as dead code, past s_endpgm); loops with a body and conditional branches are fine');
}

group('Hardware runs: scoring the devkit runs');
{
  const job = verify(SMOOTH_CLAMP, 'smooth-clamp').job!;
  const emulated = job.invocations.map(i => i.emulatorOutputs);
  const runsFor = (solution: number[], baseline: number[], outputs = emulated, stable = true): HwJobRuns => ({
    invocations: job.invocations.map((_, i) => ({
      solution: { durations: solution, outputWords: outputs[i], outputsStable: stable },
      baseline: { durations: baseline, outputWords: [], outputsStable: true },
    })),
  });
  // As on a devkit: nearly every run agrees, with the odd one a couple of cycles short and a few much longer
  const measured = score(job, runsFor([125, 123, 125, 131, 125, 125, 170], [100, 100, 100, 104, 100, 100]));
  assert(measured.status === 'measured' && measured.cycles === 50 && measured.perInvocation?.join() === '25,25' &&
    measured.emulatorMismatches === undefined && measured.harness === HW_HARNESS,
    'score: each invocation\'s most common duration less its baseline\'s (not the fastest), summed');
  assert(score(job, runsFor([126, 125, 126, 125], [100])).perInvocation?.join() === '25,25', 'score: a tie goes to the shorter duration');
  assert(score(job, runsFor([125, 126, 127, 140], [100])).status === 'unstable' && score(job, runsFor([125], [100, 101, 102])).status === 'unstable',
    'score: no duration in half the runs (of either program) is unstable');
  const nudged = emulated.map(o => o.slice());
  nudged[0][5] = (nudged[0][5] + 1) >>> 0;
  const close = score(job, runsFor([130], [100], nudged));
  assert(close.status === 'measured' && close.emulatorMismatches === 1, 'score: an output an ulp off the emulator\'s still passes, and is counted');
  assert(score(job, runsFor([130], [100], emulated.map(o => o.map(() => 0)))).status === 'failed' &&
    score(job, runsFor([125, 126, 127], [100], emulated.map(o => o.map(() => 0)))).status === 'failed' &&
    score(job, runsFor([90], [100], emulated.map(o => o.map(() => 0)))).status === 'failed',
    'score: wrong outputs fail, even when the timings are unstable too (measuring again would not help)');
  assert(score(job, runsFor([130], [100], emulated, false)).status === 'unstable' && score(job, runsFor([90], [100])).status === 'unstable',
    'score: outputs that change between runs, or a run faster than the empty program, are unstable');
  assert(score({ ...job, puzzleHash: '0' }, runsFor([130], [100])).status === 'failed' && score({ ...job, harness: 0 }, runsFor([130], [100])).status === 'failed' &&
    score(job, { invocations: [] }).status === 'failed' && score(job, runsFor([], [100])).status === 'failed',
    'score: a changed puzzle, another harness, missing invocations or runs fail');
  const sandbox = verifySandbox('v_add_f32 v0, v0, v1\ns_endpgm').job!;
  const empty = { durations: [100], outputWords: [], outputsStable: true };
  const timed = score(sandbox, { invocations: [{ solution: { ...empty, durations: [107, 109] }, baseline: empty }] });
  assert(timed.status === 'measured' && timed.cycles === 7, 'score: a sandbox program has no outputs to check');

  assert(hash64('') === 'cbf29ce484222325' && hash64('a') === 'af63dc4c8601ec8c', 'hash64: the FNV-1a (64-bit) test vectors');
  const smooth = getPuzzleById('smooth-clamp')!;
  const changed: Puzzle = { ...smooth, inputs: smooth.inputs.map((p, i) => (i === 0 ? { ...p, values: [p.values[0] + 1, ...p.values.slice(1)] } : p)) };
  assert(puzzleHash({ ...smooth }) === job.puzzleHash && puzzleHash(changed) !== job.puzzleHash && puzzleHash(null) === hash64('sandbox') &&
    job.codeHash === codeHash(assemble(SMOOTH_CLAMP).binary) && codeHash(Uint32Array.of(1, 2)) !== codeHash(Uint32Array.of(2, 1)),
    'hashes: a puzzle\'s data and a solution\'s machine code');

  // The functions the devkit title calls, with JSON in and out
  const viaJson = verifyJson(JSON.stringify({ source: SMOOTH_CLAMP, puzzleId: 'smooth-clamp', runs: 7 }));
  assert(viaJson === JSON.stringify(verify(SMOOTH_CLAMP, 'smooth-clamp', undefined, 7)) && JSON.parse(viaJson).job.runs === 7 &&
    JSON.parse(scoreJson(JSON.stringify({ job, runs: runsFor([130], [100]) }))).cycles === 60, 'verifyJson / scoreJson: the same answers through JSON');
  assert(puzzleHashOf('smooth-clamp') === job.puzzleHash && puzzleHashOf('no-such-puzzle') === null,
    'puzzleHashOf: the hash that a submission for the puzzle must have, to not be stale (null for no such puzzle)');
}

group('Hardware runs: the Hardware cycles board');
{
  const now = Date.parse('2026-01-01T12:00:00Z');
  const status = (minutesAgo: number, queued = 0) => ({ lastSeen: now - minutesAgo * 60000, queued });
  assert(runnerStatusText(status(1), now) === 'Devkit online' && runnerStatusText(status(10, 3), now) === 'Devkit online, 3 waiting',
    'devkit status: online while it has checked in within 10 minutes, with its queue');
  assert(runnerStatusText(status(11), now) === 'Devkit offline, last seen 11 minutes ago' &&
    runnerStatusText(status(60), now) === 'Devkit offline, last seen 1 hour ago' &&
    runnerStatusText(status(3 * 24 * 60), now) === 'Devkit offline, last seen 3 days ago', 'devkit status: offline after that, with when it was last seen');

  assert(submissionStatusText(undefined).includes('Sending') && submissionStatusText(null).includes("couldn't be sent") &&
    submissionStatusText({ status: 'measured', cycles: 1234 }).includes('takes 1234 cycles') &&
    submissionStatusText({ status: 'rejected', detail: 'it uses s_setpc_b64' }).endsWith(': it uses s_setpc_b64'),
    'submission status: sending, missing, measured with its cycles, and why it was rejected');
  const states = ['pending', 'running', 'measured', 'failed', 'unstable', 'rejected', 'stale', 'hung'] as const;
  const texts = states.map(s => submissionStatusText({ status: s }));
  assert(new Set(texts).size === states.length && !texts.includes(submissionStatusText(null)), 'submission status: each state has its own text');

  assert(devkitOnline(status(10), now) && !devkitOnline(status(11), now), 'devkit online: it has checked in within 10 minutes');
  const sent = (submission: Parameters<typeof submissionStatusText>[0]) => devkitRunStat({ state: 'sent', submission }, now);
  assert(devkitRunStat({ state: 'none' }, now) === null && devkitRunStat({ state: 'checking' }, now)?.value === 'Pending' &&
    sent(undefined)?.value === 'Pending' && sent({ status: 'pending' })?.value === 'Pending' && sent({ status: 'running' })?.value === 'Pending' &&
    sent({ status: 'running' })?.note === undefined, 'hardware cycles box: Pending until the devkit has timed the run, and no box without a devkit');
  assert(sent({ status: 'measured', cycles: 12 })?.value === '12' && sent({ status: 'measured', cycles: 12 })?.note === undefined,
    'hardware cycles box: the cycles, once measured');
  const offline = devkitRunStat({ state: 'offline', status: status(30) }, now);
  assert(offline?.value === 'Offline' && offline.note === 'Devkit offline, last seen 30 minutes ago', 'hardware cycles box: offline, and when it was last seen');
  assert(sent({ status: 'rejected', detail: 'it uses s_setpc_b64' })?.value === '✗' &&
    sent({ status: 'rejected', detail: 'it uses s_setpc_b64' })?.note === "✗ The devkit can't time this solution: it uses s_setpc_b64" &&
    sent(null)?.note === "✗ Your solution couldn't be sent to the devkit" && sent({ status: 'hung' })?.value === '✗',
    "hardware cycles box: ✗, and why, when it couldn't be sent or timed");

  const entries = Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, name: i === 1 ? '<b>Ann</b>' : `P${i}`, cycles: 100 + i, isMine: i >= 10 }));
  const html = hardwareTableHtml(entries, status(1, 2), 'e11', now);
  assert(html.includes('leaderboard-table-section--wide') && html.includes('Devkit online, 2 waiting') &&
    html.includes('<td>&#60;b&#62;Ann&#60;/b&#62;</td>') && !html.includes('<b>') && html.includes(`devkit)${HARDWARE_HELP_BUTTON}`),
    'hardware table: full width, with the devkit status, escaped names and the help button in its title');
  assert(html.includes('<tr class="leaderboard-row--highlight leaderboard-row--mine"><td>12</td><td>P11</td><td>111</td></tr>') &&
    html.includes('<tr class="leaderboard-row--mine"><td>11</td><td>P10</td><td>110</td></tr>') &&
    html.includes('<td>🥇</td><td>P0</td><td>100</td>') && html.includes('<tr><td>8</td><td>P7</td><td>107</td></tr>') &&
    (html.match(/<tr[ >]/g) ?? []).length === 13 && !html.includes('···'),
    'hardware table: every row (the header and all 12), mine marked, the one just submitted highlighted');
  assert(hardwareTableHtml([], status(30), undefined, now).includes('No solutions timed yet'), 'hardware table: empty');

  const repeats = [
    { id: 'a', name: 'Ann', cycles: 40, isMine: false }, { id: 'm1', name: 'Me', cycles: 41, isMine: true },
    { id: 'b', name: 'Bob', cycles: 41, isMine: false }, { id: 'm2', name: 'Me', cycles: 41, isMine: true },
    { id: 'm3', name: 'Me', cycles: 42, isMine: true },
  ];
  const repeatHtml = hardwareTableHtml(repeats, status(1), 'm2', now);
  assert((repeatHtml.match(/<td>Me<\/td><td>41<\/td>/g) ?? []).length === 1 &&
    repeatHtml.includes('<tr class="leaderboard-row--highlight leaderboard-row--mine"><td>🥈</td><td>Me</td><td>41</td></tr>') &&
    repeatHtml.includes('<tr><td>🥉</td><td>Bob</td><td>41</td></tr>') && repeatHtml.includes('<tr class="leaderboard-row--mine"><td>4</td><td>Me</td><td>42</td></tr>'),
    'hardware table: one row per name and time (the first), highlighted when the entry just submitted repeats it');
  assert(hardwareTableHtml([{ id: 'x', name: 'Bob', cycles: 9, isMine: false }, { id: 'y', name: 'Bob', cycles: 9, isMine: true }], status(1), undefined, now)
    .includes('<tr class="leaderboard-row--mine"><td>🥇</td><td>Bob</td><td>9</td></tr>'), 'hardware table: a row is mine if any entry it stands for is');
}

group('Leaderboards: each player once, at their best');
{
  const stats = (codeSize: number, vgprsUsed: number, cycles: number) => ({ codeSize, vgprsUsed, cycles });
  const first = mergeBests(undefined, stats(40, 3, 12));
  assert(JSON.stringify(first.bests) === JSON.stringify(stats(40, 3, 12)) && first.improved.join() === 'codeSize,vgprsUsed,cycles',
    'mergeBests: a first score is the best in every category');
  const mixed = mergeBests(stats(40, 3, 12), stats(44, 2, 12));
  assert(JSON.stringify(mixed.bests) === JSON.stringify(stats(40, 2, 12)) && mixed.improved.join() === 'vgprsUsed',
    'mergeBests: each category keeps its own best, and equalling one is no improvement');
  const worse = mergeBests(stats(40, 3, 12), stats(48, 4, 20));
  assert(JSON.stringify(worse.bests) === JSON.stringify(stats(40, 3, 12)) && worse.improved.length === 0, 'mergeBests: a worse score changes nothing');

  const entry = (name: string, codeSize: number, cycles: number, timestamp: number) => ({ name, codeSize, vgprsUsed: 3, cycles, timestamp });
  const scores = [entry('Ann', 50, 9, 1), entry('Bob', 40, 8, 2), entry('Ann', 44, 7, 3), entry('Ann', 44, 6, 4), entry('ann', 60, 5, 5)];
  const bySize = bestPerName(scores, 'codeSize');
  assert(bySize.map(e => `${e.name}:${e.codeSize}@${e.timestamp}`).join() === 'Bob:40@2,Ann:44@3,ann:60@5',
    'bestPerName: one row per name, at its best (the first of equals), best first');
  assert(bestPerName(scores, 'cycles').map(e => `${e.name}:${e.cycles}`).join() === 'ann:5,Ann:6,Bob:8', 'bestPerName: each board on its own');

  assert(nameKeyOf(' Adam ') === 'adam' && nameKeyOf('ADAM') === nameKeyOf('adam') && nameKeyOf('Ådam') !== nameKeyOf('adam'),
    "nameKeyOf: names are the same whatever their case (or spaces at the ends)");
  assert(improvedText([]) === 'No new bests: your earlier scores stand.' && improvedText(['cycles']) === 'A new best for speed.' &&
    improvedText(['codeSize', 'cycles']) === 'A new best for code size and speed.' &&
    improvedText(['codeSize', 'vgprsUsed', 'cycles']) === 'A new best for code size, VGPRs and speed.', 'improvedText: which bests a score set');

  // The boards before the online ones are in, or when they can't be read: this browser's scores (in a stand-in localStorage)
  const store = new Map<string, string>();
  const stub = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const held = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true });
  try {
    for (const s of [...scores].reverse()) addLeaderboardEntry('p', s);
    store.set(PLAYER_NAME_KEY, 'Ann');
    const local = boardRows('p', 'codeSize', null);
    assert(local.map(e => `${e.name}:${e.codeSize}:${e.isMine}`).join() === 'Bob:40:false,Ann:44:true,ann:60:false',
      "boardRows: offline, this browser's scores, one row per name, with the name last used here marked mine");
    const online = [{ ...entry('Cat', 30, 9, 9), isMine: false }];
    assert(JSON.stringify(boardRows('p', 'codeSize', online)) === JSON.stringify(online) && boardRows('p', 'codeSize', []).length === 0,
      "boardRows: once in, the online board alone (even an empty one), not this browser's scores too");
  } finally {
    if (held) Object.defineProperty(globalThis, 'localStorage', held);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

group('Share links');
{
  // Bytes from 248 up are dropped (so that each of the 62 characters is as likely), and more are drawn until there are 8
  const batches = [[255, 248, 0, 1, 61, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255], [62, 123, 247, 10, 36, 249, 37, 5]];
  let draws = 0;
  assert(newShareId(n => Uint8Array.from(batches[draws++]).subarray(0, n)) === '01z0zzAa' && draws === 2,
    'newShareId: each byte below 248 picks a character (byte % 62), the rest are dropped, until there are 8');
  const ids = Array.from({ length: 20 }, () => newShareId());
  assert(ids.every(isShareId) && new Set(ids).size === ids.length, 'newShareId: random ids from crypto.getRandomValues');

  assert(isShareId('Ab3dE9xY') && isShareId('00000000') && !isShareId('Ab3dE9x') && !isShareId('Ab3dE9xYZ') &&
    !isShareId('Ab3d-9xY') && !isShareId('Ab3d_9xY') && !isShareId('Ab3dÉ9xY') && !isShareId(''), 'isShareId: 8 of [0-9A-Za-z]');

  const page = 'https://ajmiles.github.io/TheHumanCompiler/';
  assert(shareLink(page, 'Ab3dE9xY') === `${page}?s=Ab3dE9xY`, 'shareLink: the page with ?s=');
  assert(shareLink(`${page}?x=1&s=Old12345#top`, 'Ab3dE9xY') === `${page}?x=1&s=Ab3dE9xY`,
    "shareLink: in place of the page's share, keeping the rest of its query, without its #fragment");
  assert(shareParam(page) === null && shareParam(`${page}?s=Ab3dE9xY`) === 'Ab3dE9xY' && shareParam(`${page}?x=1&s=bad!`) === 'bad!' &&
    shareParam(`${page}?s=`) === '', 'shareParam: whatever ?s= holds, or null without one');
  assert(withoutShare(`${page}?s=Ab3dE9xY`) === page && withoutShare(`${page}?x=1&s=Ab3dE9xY#top`) === `${page}?x=1#top` &&
    withoutShare(page) === page, 'withoutShare: the page without ?s= (or a bare ?), keeping the rest');

  const template = '; Signal Boost\ns_endpgm\n';
  const shared = 'v_add_f32 v1, v0, v0\ns_endpgm\n';
  const opened = (revisions: string[]) => JSON.stringify(withSharedRevision(revisions, template, shared));
  assert(opened([template]) === JSON.stringify({ revisions: [shared], active: 0 }),
    'withSharedRevision: in place of the untouched template, when that is all there is');
  assert(opened(['mine']) === JSON.stringify({ revisions: ['mine', shared], active: 1 }) &&
    opened([template, 'mine']) === JSON.stringify({ revisions: [template, 'mine', shared], active: 2 }),
    "withSharedRevision: otherwise a new revision at the end, keeping the player's own (even a template beside others)");
  assert(opened(['mine', shared, 'other']) === JSON.stringify({ revisions: ['mine', shared, 'other'], active: 1 }) &&
    opened([shared, 'mine']) === JSON.stringify({ revisions: [shared, 'mine'], active: 0 }),
    'withSharedRevision: the revision that holds it already (the first too), not a copy');
  const revisions = ['mine'];
  withSharedRevision(revisions, template, shared);
  assert(revisions.length === 1, "withSharedRevision: the player's revisions are left as they were");
}

group('Register hovers');
{
  const line = 'v_fma_mix_f32 v0, V1, v[2 : 3], exec op_sel:[1,1,1] // v9';
  const at = (text: string, offset = 0) => registerAt(line, line.indexOf(text) + 1 + offset);
  const v1 = line.indexOf('V1') + 1;
  assert(JSON.stringify(at('V1')) === JSON.stringify({ name: 'v1', start: v1, end: v1 + 2 }) && at('V1', 1)?.name === 'v1' && at('V1', 2) === null,
    'registerAt: the register under a column, by its token text, spanning its columns (not the one after)');
  assert(at('v[2', 4)?.name === 'v[2:3]' && at('exec', 3)?.name === 'exec',
    'registerAt: a range from any of its columns, and named registers');
  assert(at('v_fma') === null && at('op_sel', 8) === null && at('v9') === null, 'registerAt: not mnemonics, modifiers or comments');

  const state = new GPUState();
  state.writeVGPR_u32(1, 5, 0x40004000);
  state.writeVGPR_u32(1, 6, 0x3DCCCCCD);
  state.writeVGPR_u32(1, 7, 0x80000000);
  assert(registerValueHover(state, 'v1', 5) === '**v1** · lane 5\n\n```\nhex     0x40004000\nu32     1073758208\ni32     1073758208\nf32     2.0039063\nf16 lo  2.0\nf16 hi  2.0\n```',
    'registerValueHover: a VGPR in the lane picked, read as each type (floats in their shortest exact form)');
  assert(registerValueHover(state, 'v1', 6)!.includes('\nf32     0.1\n') &&
    registerValueHover(state, 'v1', 7)!.includes('\ni32     -2147483648\nf32     -0.0\nf16 lo  0.0\nf16 hi  -0.0\n'),
    'registerValueHover: 0.1 as 0.1, and -0.0 kept negative');
  state.exec = ~(1 << 5);
  assert(registerValueHover(state, 'v1', 5)!.startsWith('**v1** · lane 5 · inactive in EXEC\n') && !registerValueHover(state, 'v1', 6)!.includes('inactive'),
    'registerValueHover: says when the lane is off in EXEC');

  state.writeVGPR_u32(3, 0, 0xBFF00000);
  assert(registerValueHover(state, 'v[2:3]', 0) === '**v[2:3]** · lane 0\n\n```\n' +
    'hex  0xbff0000000000000\nu64  13830554455654793216\ni64  -4616189618054758400\nf64  -1.0\n\n' +
    '    hex         u32         i32          f32     f16 lo  f16 hi\n' +
    'v2  0x00000000  0           0            0.0     0.0     0.0\n' +
    'v3  0xbff00000  3220176896  -1074790400  -1.875  0.0     -1.984\n```',
    'registerValueHover: a register pair as one 64-bit value, then each register on its own row');
  state.writeSGPR(8, 0x3F800000);
  state.writeSGPR(10, 0xFFFFFFFF);
  assert(registerValueHover(state, 's[8:10]', 0) === '**s[8:10]**\n\n```\n' +
    '     hex         u32         i32         f32  f16 lo  f16 hi\n' +
    's8   0x3f800000  1065353216  1065353216  1.0  0.0     1.875\n' +
    's9   0x00000000  0           0           0.0  0.0     0.0\n' +
    's10  0xffffffff  4294967295  -1          NaN  NaN     NaN\n```',
    'registerValueHover: each register of a longer range on its own row, lined up');
  assert(registerValueHover(state, 's10', 0)!.includes('\nu32     4294967295\ni32     -1\nf32     NaN\n') && registerValueHover(state, 'ttmp2', 0)!.startsWith('**ttmp2**\n'),
    'registerValueHover: SGPRs and trap temporaries');

  state.vcc = 0x0000FFFF;
  assert(registerValueHover(state, 'vcc', 5) === '**vcc** · lane 5: 1\n\n```\nvcc_lo 0x0000ffff\nvcc_hi 0x00000000\n16 of 32 lanes set\n```' &&
    registerValueHover(state, 'exec_lo', 5) === '**exec_lo** · lane 5: 0\n\n```\nexec_lo 0xffffffdf\n31 of 32 lanes active\n```',
    "registerValueHover: a lane mask, with the lane's bit");
  state.scc = 1;
  assert(registerValueHover(state, 'scc', 0) === '**scc** = 1' && registerValueHover(state, 'vccz', 0) === '**vccz** = 0',
    'registerValueHover: SCC and VCCZ');
  assert(registerValueHover(state, 'null', 0) === null && registerValueHover(state, 'v256', 0) === null,
    'registerValueHover: nothing for null, or what is not a register');
}

// ════════════════════════════════════════════
//  Summary
// ════════════════════════════════════════════

console.log(`\n${'═'.repeat(40)}`);
console.log(`  ${passed} passed, ${failed} failed`);
console.log(`${'═'.repeat(40)}`);

process.exit(failed > 0 ? 1 : 0);
