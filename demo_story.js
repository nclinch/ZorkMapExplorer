/* ==========================================================================
   Built-in Z-Machine Version 3 Demo Story Generator ("White House Cellar")
   Assembles a 100% spec-compliant Z-Machine v3 (.z3) binary at runtime so
   users can play and test the Z-Machine VM + Live Auto-Map immediately,
   before loading their own Infocom Zork (.dat / .z3 / .z5 / .z8) files.
   ========================================================================== */

(function (globalScope) {
  'use strict';

  const A0 = 'abcdefghijklmnopqrstuvwxyz';
  const A1 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const A2 = ' \n0123456789.,!?_#\'"/\\-:()';

  /** Encode any ASCII string into Z-Machine v3 packed Z-characters (Uint8Array) */
  function encodeZString(str) {
    const zc = [];
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === ' ') {
        zc.push(0);
      } else if (ch === '\n') {
        zc.push(5, 7);
      } else if (A0.indexOf(ch) !== -1) {
        zc.push(A0.indexOf(ch) + 6);
      } else if (A1.indexOf(ch) !== -1) {
        zc.push(4, A1.indexOf(ch) + 6);
      } else if (A2.indexOf(ch, 2) !== -1) {
        zc.push(5, A2.indexOf(ch, 2) + 6);
      } else {
        const code = ch.charCodeAt(0) & 0x3ff;
        zc.push(5, 6, (code >> 5) & 0x1f, code & 0x1f);
      }
    }
    if (zc.length === 0) zc.push(5);
    while (zc.length % 3 !== 0) zc.push(5);

    const out = [];
    for (let i = 0; i < zc.length; i += 3) {
      let w = (zc[i] << 10) | (zc[i + 1] << 5) | zc[i + 2];
      if (i + 3 >= zc.length) w |= 0x8000;
      out.push((w >> 8) & 0xff, w & 0xff);
    }
    return new Uint8Array(out);
  }

  /** Encode a lowercase word into 4-byte Z-Machine v3 dictionary key */
  function encodeDictKey(word) {
    const zc = [];
    const w = word.toLowerCase();
    for (let i = 0; i < w.length && zc.length < 6; i++) {
      const idx = A0.indexOf(w[i]);
      if (idx !== -1) zc.push(idx + 6);
      else {
        const a2 = A2.indexOf(w[i], 2);
        if (a2 !== -1) zc.push(5, a2 + 6);
      }
    }
    while (zc.length < 6) zc.push(5);
    const w1 = (zc[0] << 10) | (zc[1] << 5) | zc[2];
    const w2 = 0x8000 | (zc[3] << 10) | (zc[4] << 5) | zc[5];
    return new Uint8Array([(w1 >> 8) & 0xff, w1 & 0xff, (w2 >> 8) & 0xff, w2 & 0xff]);
  }

  /** Tiny clean Z-Code v3 Bytecode Emitter with symbolic labels */
  class ZAsm {
    constructor(baseAddr) {
      this.baseAddr = baseAddr;
      this.bytes = [];
      this.labels = new Map();
      this.fixups = []; // { pos, label, kind: 'branch'|'jump' }
    }
    pc() {
      return this.baseAddr + this.bytes.length;
    }
    align2() {
      if (this.pc() % 2 !== 0) this.bytes.push(0);
    }
    label(name) {
      this.labels.set(name, this.pc());
    }
    u8(v) { this.bytes.push(v & 0xff); }
    u16(v) { this.bytes.push((v >> 8) & 0xff, v & 0xff); }
    str(s) {
      for (const b of encodeZString(s)) this.bytes.push(b);
    }
    // Operand descriptor helpers: { t: 0(large)|1(small)|2(var), v: number }
    static L(v) { return { t: 0, v }; }
    static S(v) { return { t: 1, v }; }
    static V(v) { return { t: 2, v }; }

    emitVarOp(opcode, ops, storeVar = null, branchInfo = null) {
      this.u8(opcode);
      let tb = 0xff;
      for (let i = 0; i < ops.length; i++) {
        const shift = 6 - i * 2;
        tb = (tb & ~(3 << shift)) | ((ops[i].t & 3) << shift);
      }
      this.u8(tb);
      for (const op of ops) {
        if (op.t === 0) this.u16(op.v);
        else this.u8(op.v);
      }
      if (storeVar !== null) this.u8(storeVar);
      if (branchInfo) this.emitBranch(branchInfo.onTrue, branchInfo.label);
    }

    emitBranch(onTrue, label) {
      const pos = this.bytes.length;
      this.u16(0); // 14-bit signed offset placeholder
      this.fixups.push({ pos, label, onTrue, kind: 'branch' });
    }

    jump(label) {
      this.u8(0x8c); // 1OP jump (large constant)
      const pos = this.bytes.length;
      this.u16(0);
      this.fixups.push({ pos, label, kind: 'jump' });
    }

    // Convenient Z-code instruction emitters
    print(s) { this.u8(0xb2); this.str(s); }
    newLine() { this.u8(0xbb); }
    rtrue() { this.u8(0xb0); }
    rfalse() { this.u8(0xb1); }
    ret(op) {
      this.u8(0x8b | (op.t << 4));
      if (op.t === 0) this.u16(op.v); else this.u8(op.v);
    }
    showStatus() { this.u8(0xbc); }
    quit() { this.u8(0xba); }
    restart() { this.u8(0xb7); }
    save(onTrue, label) { this.u8(0xb5); this.emitBranch(onTrue, label); }
    restore(onTrue, label) { this.u8(0xb6); this.emitBranch(onTrue, label); }
    verify(onTrue, label) { this.u8(0xbd); this.emitBranch(onTrue, label); }

    printObj(op) { this.u8(0x8a | (op.t << 4)); if (op.t === 0) this.u16(op.v); else this.u8(op.v); }
    printPaddr(op) { this.u8(0x8d | (op.t << 4)); if (op.t === 0) this.u16(op.v); else this.u8(op.v); }
    printNum(op) { this.emitVarOp(0xe6, [op]); }
    sread(textBuf, parseBuf) { this.emitVarOp(0xe4, [ZAsm.L(textBuf), ZAsm.L(parseBuf)]); }
    call(packedAddr, args, storeVar) { this.emitVarOp(0xe0, [ZAsm.L(packedAddr), ...args], storeVar); }

    store(varNum, op) { this.emitVarOp(0xcd, [ZAsm.S(varNum), op]); }
    add(a, b, dest) { this.emitVarOp(0xd4, [a, b], dest); }
    loadw(arr, idx, dest) { this.emitVarOp(0xcf, [arr, idx], dest); }
    loadb(arr, idx, dest) { this.emitVarOp(0xd0, [arr, idx], dest); }
    getProp(obj, prop, dest) { this.emitVarOp(0xd1, [obj, prop], dest); }
    insertObj(obj, dest) { this.emitVarOp(0xce, [obj, dest]); }
    setAttr(obj, attr) { this.emitVarOp(0xcb, [obj, attr]); }
    clearAttr(obj, attr) { this.emitVarOp(0xcc, [obj, attr]); }

    je(ops, onTrue, label) { this.emitVarOp(0xc1, ops, null, { onTrue, label }); }
    jin(a, b, onTrue, label) { this.emitVarOp(0xc6, [a, b], null, { onTrue, label }); }
    testAttr(obj, attr, onTrue, label) { this.emitVarOp(0xca, [obj, attr], null, { onTrue, label }); }
    jz(op, onTrue, label) {
      this.u8(0x80 | (op.t << 4));
      if (op.t === 0) this.u16(op.v); else this.u8(op.v);
      this.emitBranch(onTrue, label);
    }
    getChild(op, dest, onTrue, label) {
      this.u8(0x82 | (op.t << 4));
      if (op.t === 0) this.u16(op.v); else this.u8(op.v);
      this.u8(dest);
      this.emitBranch(onTrue, label);
    }
    getSibling(op, dest, onTrue, label) {
      this.u8(0x81 | (op.t << 4));
      if (op.t === 0) this.u16(op.v); else this.u8(op.v);
      this.u8(dest);
      this.emitBranch(onTrue, label);
    }

    resolve() {
      for (const fx of this.fixups) {
        const target = this.labels.get(fx.label);
        if (target === undefined) throw new Error('Unresolved ZAsm label: ' + fx.label);
        const pcAfter = this.baseAddr + fx.pos + 2;
        const offset = target - pcAfter + 2;
        if (fx.kind === 'jump') {
          const val = offset & 0xffff;
          this.bytes[fx.pos] = (val >> 8) & 0xff;
          this.bytes[fx.pos + 1] = val & 0xff;
        } else {
          const signed14 = offset & 0x3fff;
          const b1 = (fx.onTrue ? 0x80 : 0x00) | ((signed14 >> 8) & 0x3f);
          const b2 = signed14 & 0xff;
          this.bytes[fx.pos] = b1;
          this.bytes[fx.pos + 1] = b2;
        }
      }
    }
  }

  /** Build the complete valid Z-Machine v3 demo story binary (Uint8Array) */
  function buildDemoStoryZ3() {
    const GLOBALS_ADDR = 0x0080;
    const TEXT_BUF = 0x0280;
    const PARSE_BUF = 0x02c0;
    const OBJ_TABLE = 0x0380;
    const PROP_DATA_START = 0x0450;
    const STATIC_MEM = 0x0900;
    const DICT_ADDR = 0x0900;
    const HIGH_MEM = 0x0c00;

    // Global variable numbers (16..255)
    const G_LOC = 16;   // G00: current room object
    const G_SCORE = 17; // G01: score
    const G_TURNS = 18; // G02: turns
    const G_W1 = 19;    // parsed word 1 dict addr
    const G_W2 = 20;    // parsed word 2 dict addr
    const G_W3 = 24;    // parsed word 3 dict addr (for adjectives like "coiled rope", "brass lantern")
    const G_DIR = 21;   // movement property number
    const G_TARGET = 22;// resolved object
    const G_DEST = 23;  // destination room

    // Attributes
    const ATTR_TAKEABLE = 1;
    const ATTR_LIT = 2;
    const ATTR_DARK = 3;
    const ATTR_SCORED = 4;

    // Object IDs
    const OBJ_WEST = 1;
    const OBJ_NORTH = 2;
    const OBJ_BEHIND = 3;
    const OBJ_KITCHEN = 4;
    const OBJ_LIVING = 5;
    const OBJ_ATTIC = 6;
    const OBJ_CELLAR = 7;
    const OBJ_TROLL_ROOM = 8;
    const OBJ_PLAYER = 9;
    const OBJ_LEAFLET = 10;
    const OBJ_LAMP = 11;
    const OBJ_SWORD = 12;
    const OBJ_ROPE = 13;
    const OBJ_CHALICE = 14;

    // 1. Build sorted Dictionary at DICT_ADDR
    const vocabWords = [
      'n', 'north', 's', 'south', 'e', 'east', 'w', 'west',
      'ne', 'northeast', 'nw', 'northwest', 'se', 'southeast', 'sw', 'southwest',
      'u', 'up', 'd', 'down', 'in', 'enter', 'out', 'exit',
      'look', 'l', 'i', 'inv', 'inventory',
      'take', 'get', 'drop', 'examine', 'x', 'read',
      'light', 'on', 'off', 'lamp', 'lantern', 'sword', 'leaflet', 'rope', 'chalice',
      'save', 'restore', 'restart', 'score', 'help', 'quit', 'verify', 'xyzzy'
    ];

    const dictEntries = vocabWords.map((w) => ({ word: w, key: encodeDictKey(w) }));
    dictEntries.sort((a, b) => {
      for (let i = 0; i < 4; i++) {
        if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
      }
      return 0;
    });

    const dictBytes = [];
    const seps = [46, 44, 34]; // . , "
    dictBytes.push(seps.length, ...seps);
    const ENTRY_LEN = 7;
    dictBytes.push(ENTRY_LEN);
    dictBytes.push((dictEntries.length >> 8) & 0xff, dictEntries.length & 0xff);

    const dictAddrOf = {};
    for (const ent of dictEntries) {
      dictAddrOf[ent.word] = DICT_ADDR + dictBytes.length;
      dictBytes.push(ent.key[0], ent.key[1], ent.key[2], ent.key[3], 0, 0, 0);
    }

    // 2. Pack room & item description strings in HIGH_MEM
    const strChunk = [];
    const packStr = (text) => {
      while ((HIGH_MEM + strChunk.length) % 2 !== 0) strChunk.push(0);
      const packed = (HIGH_MEM + strChunk.length) / 2;
      for (const b of encodeZString(text)) strChunk.push(b);
      return packed;
    };

    const STR_DESC = {
      [OBJ_WEST]: packStr('You are standing in an open field west of a white house, with a boarded front door. A footpath winds northeast and south around the house.'),
      [OBJ_NORTH]: packStr('You are facing the north side of a white house. A narrow path leads southeast behind the house, and southwest back to the front lawn.'),
      [OBJ_BEHIND]: packStr('You are behind the white house. A small rear window is slightly ajar - you can go WEST or IN to climb inside the Kitchen.'),
      [OBJ_KITCHEN]: packStr('You are in the kitchen of the white house. A wooden staircase climbs UP to the Attic, a doorway leads WEST to the Living Room, and the window leads EAST/OUT.'),
      [OBJ_LIVING]: packStr('You are in the living room. An ornate wooden trophy case gleams beside the wall, and a sturdy trap door opens DOWN into the shadows. A doorway leads EAST to the Kitchen.'),
      [OBJ_ATTIC]: packStr('This is the attic. Dust motes drift through a sliver of light from the eaves. The only exit is a creaking stairway leading DOWN.'),
      [OBJ_CELLAR]: packStr('You are in a dark, damp cellar beneath the white house! Rough stone stairs lead UP to the Living Room, and a chilling draft blows from a cavern passage to the NORTH.'),
      [OBJ_TROLL_ROOM]: packStr('This is a wide stone chamber carved beneath the house! Torch brackets line the mossy walls, and a tunnel leads SOUTH back to the Cellar.'),
      [OBJ_LEAFLET]: packStr('WELCOME TO ZORK MAP EXPLORER (Built-In Z3 Demo)!\nThis demo runs on genuine Z-Machine v3 bytecode. Explore the house, grab the brass lantern and elvish sword in the Living Room, light the lamp, descend into the Cellar, and claim the Jeweled Chalice in the Troll Room!'),
      [OBJ_LAMP]: packStr('A heavy battery-powered brass lantern. Type "light lamp" to illuminate dark underground rooms!'),
      [OBJ_SWORD]: packStr('An elvish sword of great antiquity, glowing with a faint silvery-blue sheen.'),
      [OBJ_ROPE]: packStr('A sturdy coil of hemp rope - every seasoned subterranean explorer carries one.'),
      [OBJ_CHALICE]: packStr('A magnificent silver-and-ruby chalice! Carrying it proves you conquered the White House Cellar!')
    };

    // 3. Build Object Table (14 objects)
    const objDefs = [
      { id: OBJ_WEST, name: 'West of House', parent: 0, attrs: [], props: { 1: OBJ_NORTH, 5: OBJ_NORTH, 2: OBJ_BEHIND, 7: OBJ_BEHIND, 15: STR_DESC[OBJ_WEST] } },
      { id: OBJ_NORTH, name: 'North of House', parent: 0, attrs: [], props: { 8: OBJ_WEST, 4: OBJ_WEST, 7: OBJ_BEHIND, 3: OBJ_BEHIND, 15: STR_DESC[OBJ_NORTH] } },
      { id: OBJ_BEHIND, name: 'Behind House', parent: 0, attrs: [], props: { 6: OBJ_NORTH, 1: OBJ_NORTH, 2: OBJ_WEST, 4: OBJ_KITCHEN, 11: OBJ_KITCHEN, 15: STR_DESC[OBJ_BEHIND] } },
      { id: OBJ_KITCHEN, name: 'Kitchen', parent: 0, attrs: [], props: { 3: OBJ_BEHIND, 12: OBJ_BEHIND, 4: OBJ_LIVING, 9: OBJ_ATTIC, 15: STR_DESC[OBJ_KITCHEN] } },
      { id: OBJ_LIVING, name: 'Living Room', parent: 0, attrs: [], props: { 3: OBJ_KITCHEN, 10: OBJ_CELLAR, 15: STR_DESC[OBJ_LIVING] } },
      { id: OBJ_ATTIC, name: 'Attic', parent: 0, attrs: [], props: { 10: OBJ_KITCHEN, 15: STR_DESC[OBJ_ATTIC] } },
      { id: OBJ_CELLAR, name: 'Cellar', parent: 0, attrs: [ATTR_DARK], props: { 9: OBJ_LIVING, 1: OBJ_TROLL_ROOM, 15: STR_DESC[OBJ_CELLAR] } },
      { id: OBJ_TROLL_ROOM, name: 'Troll Room', parent: 0, attrs: [ATTR_DARK], props: { 2: OBJ_CELLAR, 15: STR_DESC[OBJ_TROLL_ROOM] } },
      { id: OBJ_PLAYER, name: 'yourself', parent: OBJ_WEST, attrs: [], props: {} },
      { id: OBJ_LEAFLET, name: 'leaflet', parent: OBJ_WEST, attrs: [ATTR_TAKEABLE], props: { 15: STR_DESC[OBJ_LEAFLET], 16: dictAddrOf.leaflet, 17: dictAddrOf.leaflet } },
      { id: OBJ_LAMP, name: 'brass lantern', parent: OBJ_LIVING, attrs: [ATTR_TAKEABLE], props: { 15: STR_DESC[OBJ_LAMP], 16: dictAddrOf.lamp, 17: dictAddrOf.lantern } },
      { id: OBJ_SWORD, name: 'elvish sword', parent: OBJ_LIVING, attrs: [ATTR_TAKEABLE], props: { 15: STR_DESC[OBJ_SWORD], 16: dictAddrOf.sword, 17: dictAddrOf.sword } },
      { id: OBJ_ROPE, name: 'coiled rope', parent: OBJ_ATTIC, attrs: [ATTR_TAKEABLE], props: { 15: STR_DESC[OBJ_ROPE], 16: dictAddrOf.rope, 17: dictAddrOf.rope } },
      { id: OBJ_CHALICE, name: 'jeweled chalice', parent: OBJ_TROLL_ROOM, attrs: [ATTR_TAKEABLE], props: { 15: STR_DESC[OBJ_CHALICE], 16: dictAddrOf.chalice, 17: dictAddrOf.chalice } }
    ];

    // Wire initial sibling/child links automatically from `parent`
    const childrenMap = {};
    for (const o of objDefs) childrenMap[o.id] = [];
    for (const o of objDefs) {
      if (o.parent) childrenMap[o.parent].push(o.id);
    }

    const propTablesBytes = [];
    const propAddrByObj = {};

    for (const o of objDefs) {
      propAddrByObj[o.id] = PROP_DATA_START + propTablesBytes.length;
      const nameEncoded = encodeZString(o.name);
      propTablesBytes.push(nameEncoded.length / 2);
      for (const b of nameEncoded) propTablesBytes.push(b);

      // Properties MUST be in descending property number order!
      const propNums = Object.keys(o.props).map(Number).sort((a, b) => b - a);
      for (const pn of propNums) {
        const val = o.props[pn];
        if (pn >= 15) {
          // 2-byte property: size byte = ((2 - 1) << 5) | pn
          propTablesBytes.push(0x20 | (pn & 0x1f));
          propTablesBytes.push((val >> 8) & 0xff, val & 0xff);
        } else {
          // 1-byte property: size byte = ((1 - 1) << 5) | pn
          propTablesBytes.push(pn & 0x1f);
          propTablesBytes.push(val & 0xff);
        }
      }
      propTablesBytes.push(0); // property list terminator
    }

    // 4. Assemble Z-Machine v3 Routines right after strings
    while ((HIGH_MEM + strChunk.length) % 2 !== 0) strChunk.push(0);
    const CODE_BASE = HIGH_MEM + strChunk.length;
    const asm = new ZAsm(CODE_BASE);
    const L = ZAsm.L, S = ZAsm.S, V = ZAsm.V;

    // --- Routine: describe_room() (2 locals: L1=child, L2=descPaddr) ---
    asm.align2();
    const RT_DESCRIBE = asm.pc() / 2;
    asm.u8(2); asm.u16(0); asm.u16(0);
    asm.newLine();
    asm.printObj(V(G_LOC));
    asm.newLine();

    // Check if room is dark and lamp is NOT lit in player's inventory (or room)
    asm.testAttr(V(G_LOC), S(ATTR_DARK), false, 'desc_lit');
    asm.testAttr(S(OBJ_LAMP), S(ATTR_LIT), false, 'desc_dark');
    asm.jin(S(OBJ_LAMP), S(OBJ_PLAYER), true, 'desc_lit');
    asm.jin(S(OBJ_LAMP), V(G_LOC), true, 'desc_lit');

    asm.label('desc_dark');
    asm.print('It is pitch black. You are likely to be eaten by a grue.\n');
    asm.rtrue();

    asm.label('desc_lit');
    asm.getProp(V(G_LOC), S(15), 2); // L2 = packed desc addr
    asm.printPaddr(V(2));
    asm.newLine();

    // List visible items in current room (skipping player object)
    asm.getChild(V(G_LOC), 1, false, 'desc_done');
    asm.label('desc_loop');
    asm.je([V(1), S(OBJ_PLAYER)], true, 'desc_next');
    asm.print('There is a ');
    asm.printObj(V(1));
    asm.print(' here.\n');
    asm.label('desc_next');
    asm.getSibling(V(1), 1, true, 'desc_loop');
    asm.label('desc_done');
    asm.rtrue();

    // --- Routine: find_item_by_words(w2, w3) -> objId or 0 (4 locals: L1=w2, L2=w3, L3=cur, L4=propVal) ---
    asm.align2();
    const RT_FIND_ITEM = asm.pc() / 2;
    asm.u8(4); asm.u16(0); asm.u16(0); asm.u16(0); asm.u16(0);
    asm.store(3, S(OBJ_LEAFLET)); // loop objects 10..14
    asm.label('fi_loop');
    asm.getProp(V(3), S(16), 4);
    asm.jz(V(1), true, 'fi_chk_w3_16');
    asm.je([V(4), V(1)], true, 'fi_found');
    asm.label('fi_chk_w3_16');
    asm.jz(V(2), true, 'fi_chk_17');
    asm.je([V(4), V(2)], true, 'fi_found');
    asm.label('fi_chk_17');
    asm.getProp(V(3), S(17), 4);
    asm.jz(V(1), true, 'fi_chk_w3_17');
    asm.je([V(4), V(1)], true, 'fi_found');
    asm.label('fi_chk_w3_17');
    asm.jz(V(2), true, 'fi_next');
    asm.je([V(4), V(2)], true, 'fi_found');
    asm.label('fi_next');
    asm.add(V(3), S(1), 3);
    asm.je([V(3), S(OBJ_CHALICE + 1)], false, 'fi_loop');
    asm.rfalse();
    asm.label('fi_found');
    asm.ret(V(3));

    // --- Main Entry Point ---
    asm.align2();
    const INITIAL_PC = asm.pc();

    asm.store(G_LOC, S(OBJ_WEST));
    asm.store(G_SCORE, S(0));
    asm.store(G_TURNS, S(0));

    asm.print('WHITE HOUSE CELLAR - Built-In Z-Machine v3 Demo\n');
    asm.print('Running live on pure JavaScript Z-Machine v3 bytecode.\n');
    asm.print('Drop any Infocom Zork file (.dat, .z3, .z5, .z8, .zblorb) onto the window anytime!\n');
    asm.call(RT_DESCRIBE, [], 0);
    asm.u8(0xb9); // pop discarded call result

    // Main Command Loop
    asm.label('main_loop');
    asm.showStatus();
    asm.newLine();
    asm.print('> ');
    asm.sread(TEXT_BUF, PARSE_BUF);

    // Check word count at PARSE_BUF + 1
    asm.loadb(L(PARSE_BUF), S(1), G_W1);
    asm.jz(V(G_W1), false, 'has_words');
    asm.print('I beg your pardon?\n');
    asm.jump('main_loop');

    asm.label('has_words');
    asm.loadw(L(PARSE_BUF), S(1), G_W1); // word 1 dict addr (bytes 2..3 -> word offset 1)
    asm.store(G_W2, S(0));
    asm.store(G_W3, S(0));
    asm.loadb(L(PARSE_BUF), S(1), G_DEST);
    asm.je([V(G_DEST), S(1)], true, 'dispatch');
    asm.loadw(L(PARSE_BUF), S(3), G_W2); // word 2 dict addr (bytes 6..7 -> word offset 3)
    asm.je([V(G_DEST), S(2)], true, 'dispatch');
    asm.loadw(L(PARSE_BUF), S(5), G_W3); // word 3 dict addr (bytes 10..11 -> word offset 5)

    asm.label('dispatch');
    asm.store(G_DIR, S(0));

    // Map direction words to property numbers 1..12
    const dirChecks = [
      [[dictAddrOf.n, dictAddrOf.north], 1],
      [[dictAddrOf.s, dictAddrOf.south], 2],
      [[dictAddrOf.e, dictAddrOf.east], 3],
      [[dictAddrOf.w, dictAddrOf.west], 4],
      [[dictAddrOf.ne, dictAddrOf.northeast], 5],
      [[dictAddrOf.nw, dictAddrOf.northwest], 6],
      [[dictAddrOf.se, dictAddrOf.southeast], 7],
      [[dictAddrOf.sw, dictAddrOf.southwest], 8],
      [[dictAddrOf.u, dictAddrOf.up], 9],
      [[dictAddrOf.d, dictAddrOf.down], 10],
      [[dictAddrOf.in, dictAddrOf.enter], 11],
      [[dictAddrOf.out, dictAddrOf.exit], 12]
    ];
    dirChecks.forEach(([words, propNum], idx) => {
      const nextLbl = `chk_dir_${idx + 1}`;
      asm.je([V(G_W1), ...words.map((w) => L(w))], false, nextLbl);
      asm.store(G_DIR, S(propNum));
      asm.jump('do_move');
      asm.label(nextLbl);
    });

    // Other verbs
    asm.je([V(G_W1), L(dictAddrOf.look), L(dictAddrOf.l)], true, 'do_look');
    asm.je([V(G_W1), L(dictAddrOf.i), L(dictAddrOf.inv), L(dictAddrOf.inventory)], true, 'do_inv');
    asm.je([V(G_W1), L(dictAddrOf.take), L(dictAddrOf.get)], true, 'do_take');
    asm.je([V(G_W1), L(dictAddrOf.drop)], true, 'do_drop');
    asm.je([V(G_W1), L(dictAddrOf.examine), L(dictAddrOf.x), L(dictAddrOf.read)], true, 'do_examine');
    asm.je([V(G_W1), L(dictAddrOf.light), L(dictAddrOf.on)], true, 'do_light');
    asm.je([V(G_W1), L(dictAddrOf.off)], true, 'do_extinguish');
    asm.je([V(G_W1), L(dictAddrOf.score)], true, 'do_score');
    asm.je([V(G_W1), L(dictAddrOf.save)], true, 'do_save');
    asm.je([V(G_W1), L(dictAddrOf.restore)], true, 'do_restore');
    asm.je([V(G_W1), L(dictAddrOf.restart)], true, 'do_restart');
    asm.je([V(G_W1), L(dictAddrOf.verify)], true, 'do_verify');
    asm.je([V(G_W1), L(dictAddrOf.help)], true, 'do_help');
    asm.je([V(G_W1), L(dictAddrOf.xyzzy)], true, 'do_xyzzy');
    asm.je([V(G_W1), L(dictAddrOf.quit)], true, 'do_quit');

    asm.print('I don\'t understand that command. Try directions (n, s, e, w, ne, nw, se, sw, up, down, in, out), look, take, drop, examine, light lamp, inventory, score, save, restore, or help.\n');
    asm.jump('main_loop');

    // --- Movement Handler ---
    asm.label('do_move');
    asm.getProp(V(G_LOC), V(G_DIR), G_DEST);
    asm.jz(V(G_DEST), false, 'move_ok');
    asm.print('You can\'t go that way.\n');
    asm.jump('main_loop');

    asm.label('move_ok');
    asm.store(G_LOC, V(G_DEST));
    asm.insertObj(S(OBJ_PLAYER), V(G_LOC));
    asm.add(V(G_TURNS), S(1), G_TURNS);
    asm.call(RT_DESCRIBE, [], 0);
    asm.u8(0xb9);
    asm.jump('main_loop');

    // --- Look ---
    asm.label('do_look');
    asm.call(RT_DESCRIBE, [], 0);
    asm.u8(0xb9);
    asm.jump('main_loop');

    // --- Inventory ---
    asm.label('do_inv');
    asm.getChild(S(OBJ_PLAYER), G_TARGET, true, 'inv_has');
    asm.print('You are empty-handed.\n');
    asm.jump('main_loop');
    asm.label('inv_has');
    asm.print('You are carrying:\n');
    asm.label('inv_loop');
    asm.print('  A ');
    asm.printObj(V(G_TARGET));
    asm.newLine();
    asm.getSibling(V(G_TARGET), G_TARGET, true, 'inv_loop');
    asm.jump('main_loop');

    // --- Take ---
    asm.label('do_take');
    asm.call(RT_FIND_ITEM, [V(G_W2), V(G_W3)], G_TARGET);
    asm.jz(V(G_TARGET), false, 'take_found');
    asm.print('Take what? (Try: take leaflet, take lamp, take sword, take rope, take chalice)\n');
    asm.jump('main_loop');
    asm.label('take_found');
    asm.jin(V(G_TARGET), S(OBJ_PLAYER), false, 'take_check_room');
    asm.print('You already have that.\n');
    asm.jump('main_loop');
    asm.label('take_check_room');
    asm.jin(V(G_TARGET), V(G_LOC), true, 'take_do');
    asm.print('You don\'t see that here.\n');
    asm.jump('main_loop');
    asm.label('take_do');
    asm.insertObj(V(G_TARGET), S(OBJ_PLAYER));
    asm.add(V(G_TURNS), S(1), G_TURNS);
    asm.print('Taken.\n');
    // Award score on first pickup of key treasures
    asm.testAttr(V(G_TARGET), S(ATTR_SCORED), true, 'main_loop');
    asm.setAttr(V(G_TARGET), S(ATTR_SCORED));
    asm.je([V(G_TARGET), S(OBJ_CHALICE)], false, 'score_normal');
    asm.add(V(G_SCORE), S(20), G_SCORE);
    asm.print('*** You claimed the Jeweled Chalice! (+20 points) ***\n');
    asm.jump('check_win');
    asm.label('score_normal');
    asm.add(V(G_SCORE), S(10), G_SCORE);
    asm.label('check_win');
    asm.je([V(G_SCORE), S(60)], false, 'main_loop');
    asm.print('\n========================================\n');
    asm.print('*** CONGRATULATIONS! DEMO COMPLETE! ***\n');
    asm.print('You collected all 5 treasures for a perfect 60/60 score in ');
    asm.printNum(V(G_TURNS));
    asm.print(' moves!\n');
    asm.print('Feel free to keep exploring the Live Map, or drop any Infocom Zork file (.dat, .z3-.z8, .zblorb) onto the window to start a full adventure.\n');
    asm.print('========================================\n');
    asm.jump('main_loop');

    // --- Drop ---
    asm.label('do_drop');
    asm.call(RT_FIND_ITEM, [V(G_W2), V(G_W3)], G_TARGET);
    asm.jz(V(G_TARGET), true, 'drop_missing');
    asm.jin(V(G_TARGET), S(OBJ_PLAYER), true, 'drop_do');
    asm.label('drop_missing');
    asm.print('You aren\'t carrying that.\n');
    asm.jump('main_loop');
    asm.label('drop_do');
    asm.insertObj(V(G_TARGET), V(G_LOC));
    asm.add(V(G_TURNS), S(1), G_TURNS);
    asm.print('Dropped.\n');
    asm.jump('main_loop');

    // --- Examine / Read ---
    asm.label('do_examine');
    asm.call(RT_FIND_ITEM, [V(G_W2), V(G_W3)], G_TARGET);
    asm.jz(V(G_TARGET), true, 'exam_missing');
    asm.jin(V(G_TARGET), S(OBJ_PLAYER), true, 'exam_show');
    asm.jin(V(G_TARGET), V(G_LOC), true, 'exam_show');
    asm.label('exam_missing');
    asm.print('You don\'t see that here.\n');
    asm.jump('main_loop');
    asm.label('exam_show');
    asm.getProp(V(G_TARGET), S(15), G_DEST);
    asm.printPaddr(V(G_DEST));
    asm.newLine();
    asm.jump('main_loop');

    // --- Light / Extinguish Lamp ---
    asm.label('do_light');
    asm.jin(S(OBJ_LAMP), S(OBJ_PLAYER), true, 'light_ok');
    asm.jin(S(OBJ_LAMP), V(G_LOC), true, 'light_ok');
    asm.print('You don\'t have the brass lantern here.\n');
    asm.jump('main_loop');
    asm.label('light_ok');
    asm.setAttr(S(OBJ_LAMP), S(ATTR_LIT));
    asm.add(V(G_TURNS), S(1), G_TURNS);
    asm.print('The brass lantern is now on, casting a warm golden glow!\n');
    asm.call(RT_DESCRIBE, [], 0);
    asm.u8(0xb9);
    asm.jump('main_loop');

    asm.label('do_extinguish');
    asm.clearAttr(S(OBJ_LAMP), S(ATTR_LIT));
    asm.print('The brass lantern is now off.\n');
    asm.jump('main_loop');

    // --- Score / Save / Restore / Restart / Verify / Help / XYZZY / Quit ---
    asm.label('do_score');
    asm.print('Your score is ');
    asm.printNum(V(G_SCORE));
    asm.print(' of a possible 60, in ');
    asm.printNum(V(G_TURNS));
    asm.print(' moves.\n');
    asm.je([V(G_SCORE), S(60)], false, 'main_loop');
    asm.print('*** Demo Complete! You have earned the maximum score of 60/60! ***\n');
    asm.jump('main_loop');

    asm.label('do_save');
    asm.save(true, 'save_ok');
    asm.print('Save failed.\n');
    asm.jump('main_loop');
    asm.label('save_ok');
    asm.print('Ok. Game saved.\n');
    asm.jump('main_loop');

    asm.label('do_restore');
    asm.restore(true, 'restore_ok');
    asm.print('Restore failed (no saved snapshot found).\n');
    asm.jump('main_loop');
    asm.label('restore_ok');
    asm.print('Ok.\n');
    asm.jump('main_loop');

    asm.label('do_restart');
    asm.restart();

    asm.label('do_verify');
    asm.verify(true, 'verify_ok');
    asm.print('Checksum verification FAILED!\n');
    asm.jump('main_loop');
    asm.label('verify_ok');
    asm.print('Good! Story file checksum verified cleanly.\n');
    asm.jump('main_loop');

    asm.label('do_help');
    asm.print('Commands: n, s, e, w, ne, nw, se, sw, up, down, in, out, look, inventory, take <item>, drop <item>, examine <item>, read leaflet, light lamp, score, save, restore, verify, restart, quit.\n');
    asm.jump('main_loop');

    asm.label('do_xyzzy');
    asm.print('A hollow voice says "Fool."\n');
    asm.jump('main_loop');

    asm.label('do_quit');
    asm.print('Thanks for playing! Drop any Zork .dat/.z3/.z5/.z8 file to continue your adventure.\n');
    asm.quit();

    asm.resolve();

    // 5. Assemble complete story image & compute Z-Machine checksum
    let totalLen = CODE_BASE + asm.bytes.length;
    if (totalLen % 2 !== 0) totalLen += 1;
    const mem = new Uint8Array(totalLen);

    // Header
    mem[0x00] = 3; // Z-machine Version 3
    mem[0x01] = 0x00; // Score/Turns status line
    mem[0x02] = 0; mem[0x03] = 1; // Release 1
    mem[0x04] = (HIGH_MEM >> 8) & 0xff; mem[0x05] = HIGH_MEM & 0xff;
    mem[0x06] = (INITIAL_PC >> 8) & 0xff; mem[0x07] = INITIAL_PC & 0xff;
    mem[0x08] = (DICT_ADDR >> 8) & 0xff; mem[0x09] = DICT_ADDR & 0xff;
    mem[0x0a] = (OBJ_TABLE >> 8) & 0xff; mem[0x0b] = OBJ_TABLE & 0xff;
    mem[0x0c] = (GLOBALS_ADDR >> 8) & 0xff; mem[0x0d] = GLOBALS_ADDR & 0xff;
    mem[0x0e] = (STATIC_MEM >> 8) & 0xff; mem[0x0f] = STATIC_MEM & 0xff;
    const serial = '261210';
    for (let i = 0; i < 6; i++) mem[0x12 + i] = serial.charCodeAt(i);
    const fileLenWord = totalLen / 2;
    mem[0x1a] = (fileLenWord >> 8) & 0xff;
    mem[0x1b] = fileLenWord & 0xff;

    // Input buffer max sizes
    mem[TEXT_BUF] = 60;
    mem[PARSE_BUF] = 12;

    // Write Object Entries (v3: 9 bytes each starting at OBJ_TABLE + 62)
    for (const o of objDefs) {
      const addr = OBJ_TABLE + 62 + (o.id - 1) * 9;
      for (const attr of o.attrs) {
        mem[addr + (attr >> 3)] |= 0x80 >> (attr & 7);
      }
      mem[addr + 4] = o.parent;
      // Sibling
      let sib = 0;
      if (o.parent) {
        const list = childrenMap[o.parent];
        const idx = list.indexOf(o.id);
        if (idx >= 0 && idx + 1 < list.length) sib = list[idx + 1];
      }
      mem[addr + 5] = sib;
      mem[addr + 6] = childrenMap[o.id].length > 0 ? childrenMap[o.id][0] : 0;
      const pt = propAddrByObj[o.id];
      mem[addr + 7] = (pt >> 8) & 0xff;
      mem[addr + 8] = pt & 0xff;
    }

    // Write Property Tables, Dictionary, Strings, and Code
    mem.set(propTablesBytes, PROP_DATA_START);
    mem.set(dictBytes, DICT_ADDR);
    mem.set(strChunk, HIGH_MEM);
    mem.set(asm.bytes, CODE_BASE);

    // Compute valid Z-machine v3 checksum (sum of bytes 0x40..end mod 65536)
    let checksum = 0;
    for (let i = 0x40; i < totalLen; i++) {
      checksum = (checksum + mem[i]) & 0xffff;
    }
    mem[0x1c] = (checksum >> 8) & 0xff;
    mem[0x1d] = checksum & 0xff;

    return mem;
  }

  globalScope.buildDemoStoryZ3 = buildDemoStoryZ3;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildDemoStoryZ3 };
  }
})(typeof window !== 'undefined' ? window : globalThis);
