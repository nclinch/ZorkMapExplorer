/* ==========================================================================
   Z-Machine Virtual Machine (Versions 1-5, 8 + Blorb Extractor)
   Pure JavaScript implementation of the Z-Machine Standards Document 1.1
   with live Object Tree & Status introspection for real-time auto-mapping.
   ========================================================================== */

(function (globalScope) {
  'use strict';

  // Standard Z-Machine default alphabets (v2+ / v3+)
  const A0 = 'abcdefghijklmnopqrstuvwxyz';
  const A1 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const A2 = ' \n0123456789.,!?_#\'"/\\-:()';

  // Default ZSCII 155..223 -> Unicode translation table (Standard 1.1)
  const ZSCII_EXTRA = [
    'ä','ö','ü','Ä','Ö','Ü','ß','»','«','ë','ï','ÿ','Ë','Ï','á','é',
    'í','ó','ú','ý','Á','É','Í','Ó','Ú','Ý','à','è','ì','ò','ù','À',
    'È','Ì','Ò','Ù','â','ê','î','ô','û','Â','Ê','Î','Ô','Û','å','Å',
    'ø','Ø','ã','ñ','õ','Ã','Ñ','Õ','æ','Æ','ç','Ç','þ','ð','Þ','Ð',
    '£','œ','Œ','¡','¿'
  ];

  function toInt16(v) {
    v &= 0xffff;
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  function toUint16(v) {
    return v & 0xffff;
  }

  /**
   * Extract raw Z-code bytes from a Blorb (.zblorb / .blb) container if applicable.
   * Returns { bytes: Uint8Array, isBlorb: boolean }.
   */
  function extractStoryBytes(rawBuffer) {
    const bytes = rawBuffer instanceof Uint8Array ? rawBuffer : new Uint8Array(rawBuffer);
    if (bytes.length >= 12) {
      const form = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
      const ifrs = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (form === 'FORM' && ifrs === 'IFRS') {
        let offset = 12;
        while (offset + 8 <= bytes.length) {
          const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
          const len =
            ((bytes[offset + 4] << 24) >>> 0) +
            (bytes[offset + 5] << 16) +
            (bytes[offset + 6] << 8) +
            bytes[offset + 7];
          const dataStart = offset + 8;
          if (id === 'ZCOD' && dataStart + len <= bytes.length) {
            return { bytes: bytes.slice(dataStart, dataStart + len), isBlorb: true };
          }
          offset = dataStart + len + (len % 2);
        }
        throw new Error('Blorb container does not contain a ZCOD (Z-machine) story chunk.');
      }
    }
    return { bytes: new Uint8Array(bytes), isBlorb: false };
  }

  class ZMachine {
    constructor(rawBytes, callbacks = {}) {
      const extracted = extractStoryBytes(rawBytes);
      this.originalStory = extracted.bytes;
      this.isBlorb = extracted.isBlorb;
      this.cb = callbacks;

      this.version = this.originalStory[0];
      if (![1, 2, 3, 4, 5, 8].includes(this.version)) {
        throw new Error(`Unsupported Z-Machine version: ${this.version}. Supported versions: 1-5 and 8 (e.g., Zork I-III .dat/.z3, .z4, .z5, .z8).`);
      }

      this.rngState = (Date.now() & 0x7fffffff) || 1234567;
      this.rngPredictable = false;

      // Player object tracking heuristic (for live inventory & v4+ location detection)
      this.detectedPlayerObj = null;
      this.lastKnownLocation = null;

      this.initFromOriginal();
    }

    initFromOriginal() {
      this.mem = new Uint8Array(this.originalStory.length);
      this.mem.set(this.originalStory);

      this.version = this.mem[0];
      this.release = this.readU16(0x02);
      this.highMem = this.readU16(0x04);
      this.initialPC = this.readU16(0x06);
      this.dictAddr = this.readU16(0x08);
      this.objTableAddr = this.readU16(0x0a);
      this.globalsAddr = this.readU16(0x0c);
      this.staticMem = this.readU16(0x0e);
      this.abbrevAddr = this.readU16(0x18);
      this.serial = this.readAscii(0x12, 6);
      this.checksum = this.readU16(0x1c);

      this.configureHeader();

      this.pc = this.initialPC;
      this.callStack = [
        {
          returnPC: 0,
          storeVar: null,
          locals: new Uint16Array(15),
          evalStack: [],
          argCount: 0
        }
      ];

      this.running = true;
      this.waitingFor = null; // null | { kind: 'read', ... } | { kind: 'read_char', ... }
      this.halted = false;

      // Output state
      this.outputStream1 = true;
      this.stream3Stack = []; // [{ tableAddr, count }]
      this.currentWindow = 0; // 0 = lower main story, 1 = upper status window
      this.upperHeight = 0;
      this.upperLines = [];
      this.cursorRow = 1;
      this.cursorCol = 1;
      this.textStyle = 0;
      this.outputBuffer = '';
      this.undoStack = [];
      this._semanticAttrs = null;
      this._localGlobalCfg = undefined;
    }

    configureHeader() {
      if (this.version <= 3) {
        let flags1 = this.mem[0x01];
        flags1 &= ~0x10; // Status line available
        flags1 |= 0x20;  // Screen splitting available
        flags1 &= ~0x40; // Default pitch not variable
        this.mem[0x01] = flags1;
      } else {
        // v4+: bold (0x04) + italic (0x08) + fixed-width (0x10)
        this.mem[0x01] = 0x1c;
        this.mem[0x1e] = 6; // Interpreter: IBM PC
        this.mem[0x1f] = 65; // 'A'
        this.mem[0x20] = 25; // Screen height lines
        this.mem[0x21] = 80; // Screen width chars
        if (this.version >= 5) {
          this.writeU16(0x22, 80); // Screen width units
          this.writeU16(0x24, 25); // Screen height units
          this.mem[0x26] = 1; // Font width
          this.mem[0x27] = 1; // Font height
          this.mem[0x2c] = 2; // Default bg
          this.mem[0x2d] = 9; // Default fg
        }
      }
      // Standard revision 1.1
      this.mem[0x32] = 1;
      this.mem[0x33] = 1;
    }

    getStorySignature() {
      return `v${this.version}_r${this.release}_s${this.serial}_c${this.checksum.toString(16)}`;
    }

    getMetadata() {
      return {
        version: this.version,
        release: this.release,
        serial: this.serial,
        checksum: this.checksum,
        signature: this.getStorySignature(),
        fileSize: this.originalStory.length,
        isBlorb: this.isBlorb,
        isTimeGame: this.version <= 3 && Boolean(this.mem[0x01] & 0x02)
      };
    }

    /* ---------- Memory Helpers ---------- */
    readU8(addr) {
      return this.mem[addr & 0xfffff] || 0;
    }

    writeU8(addr, val) {
      if (addr < this.mem.length) {
        this.mem[addr] = val & 0xff;
      }
    }

    readU16(addr) {
      return ((this.mem[addr] || 0) << 8) | (this.mem[addr + 1] || 0);
    }

    writeU16(addr, val) {
      if (addr + 1 < this.mem.length) {
        this.mem[addr] = (val >> 8) & 0xff;
        this.mem[addr + 1] = val & 0xff;
      }
    }

    readAscii(addr, len) {
      let s = '';
      for (let i = 0; i < len; i++) {
        const b = this.readU8(addr + i);
        s += b >= 32 && b <= 126 ? String.fromCharCode(b) : '?';
      }
      return s;
    }

    unpackAddr(packed) {
      if (this.version <= 3) return packed * 2;
      if (this.version <= 5) return packed * 4;
      if (this.version === 8) return packed * 8;
      return packed * 4;
    }

    /* ---------- Frame & Variable Helpers ---------- */
    frame() {
      return this.callStack[this.callStack.length - 1];
    }

    pushStack(val) {
      this.frame().evalStack.push(toUint16(val));
    }

    popStack() {
      const st = this.frame().evalStack;
      return st.length > 0 ? st.pop() : 0;
    }

    readVar(varNum, indirect = false) {
      varNum &= 0xff;
      if (varNum === 0) {
        const st = this.frame().evalStack;
        if (st.length === 0) return 0;
        return indirect ? st[st.length - 1] : st.pop();
      }
      if (varNum <= 15) {
        return this.frame().locals[varNum - 1];
      }
      return this.readU16(this.globalsAddr + (varNum - 16) * 2);
    }

    writeVar(varNum, val, indirect = false) {
      varNum &= 0xff;
      val = toUint16(val);
      if (varNum === 0) {
        const st = this.frame().evalStack;
        if (indirect && st.length > 0) {
          st[st.length - 1] = val;
        } else {
          st.push(val);
        }
        return;
      }
      if (varNum <= 15) {
        this.frame().locals[varNum - 1] = val;
        return;
      }
      this.writeU16(this.globalsAddr + (varNum - 16) * 2, val);
    }

    readGlobal(idx) {
      return this.readU16(this.globalsAddr + idx * 2);
    }

    /* ---------- Object Table Operations ---------- */
    getObjectAddr(obj) {
      if (obj <= 0) return 0;
      if (this.version <= 3) {
        return this.objTableAddr + 62 + (obj - 1) * 9;
      }
      return this.objTableAddr + 126 + (obj - 1) * 14;
    }

    getMaxObjects() {
      // Infer safe upper bound of object table by checking first object's property table address
      const firstObjAddr = this.getObjectAddr(1);
      if (!firstObjAddr || firstObjAddr >= this.mem.length) return 0;
      const firstPropTable = this.getPropTableAddr(1);
      const entrySize = this.version <= 3 ? 9 : 14;
      const maxByVersion = this.version <= 3 ? 255 : 2048;
      if (firstPropTable > firstObjAddr) {
        return Math.min(maxByVersion, Math.floor((firstPropTable - firstObjAddr) / entrySize));
      }
      return Math.min(maxByVersion, 255);
    }

    getParent(obj) {
      if (obj <= 0) return 0;
      const a = this.getObjectAddr(obj);
      return this.version <= 3 ? this.readU8(a + 4) : this.readU16(a + 6);
    }

    setParent(obj, val) {
      if (obj <= 0) return;
      const a = this.getObjectAddr(obj);
      if (this.version <= 3) this.writeU8(a + 4, val);
      else this.writeU16(a + 6, val);
    }

    getSibling(obj) {
      if (obj <= 0) return 0;
      const a = this.getObjectAddr(obj);
      return this.version <= 3 ? this.readU8(a + 5) : this.readU16(a + 8);
    }

    setSibling(obj, val) {
      if (obj <= 0) return;
      const a = this.getObjectAddr(obj);
      if (this.version <= 3) this.writeU8(a + 5, val);
      else this.writeU16(a + 8, val);
    }

    getChild(obj) {
      if (obj <= 0) return 0;
      const a = this.getObjectAddr(obj);
      return this.version <= 3 ? this.readU8(a + 6) : this.readU16(a + 10);
    }

    setChild(obj, val) {
      if (obj <= 0) return;
      const a = this.getObjectAddr(obj);
      if (this.version <= 3) this.writeU8(a + 6, val);
      else this.writeU16(a + 10, val);
    }

    getPropTableAddr(obj) {
      if (obj <= 0) return 0;
      const a = this.getObjectAddr(obj);
      return this.version <= 3 ? this.readU16(a + 7) : this.readU16(a + 12);
    }

    testAttr(obj, attr) {
      if (obj <= 0) return false;
      const a = this.getObjectAddr(obj);
      const byteOff = attr >> 3;
      const bitMask = 0x80 >> (attr & 7);
      return (this.readU8(a + byteOff) & bitMask) !== 0;
    }

    setAttr(obj, attr) {
      if (obj <= 0) return;
      const a = this.getObjectAddr(obj);
      const byteOff = attr >> 3;
      const bitMask = 0x80 >> (attr & 7);
      this.writeU8(a + byteOff, this.readU8(a + byteOff) | bitMask);
    }

    clearAttr(obj, attr) {
      if (obj <= 0) return;
      const a = this.getObjectAddr(obj);
      const byteOff = attr >> 3;
      const bitMask = 0x80 >> (attr & 7);
      this.writeU8(a + byteOff, this.readU8(a + byteOff) & ~bitMask);
    }

    removeObj(obj) {
      if (obj <= 0) return;
      const parent = this.getParent(obj);
      if (parent === 0) return;

      const firstChild = this.getChild(parent);
      if (firstChild === obj) {
        this.setChild(parent, this.getSibling(obj));
      } else {
        let cur = firstChild;
        let guard = 0;
        while (cur !== 0 && guard++ < 4096) {
          const sib = this.getSibling(cur);
          if (sib === obj) {
            this.setSibling(cur, this.getSibling(obj));
            break;
          }
          cur = sib;
        }
      }
      this.setParent(obj, 0);
      this.setSibling(obj, 0);
    }

    insertObj(obj, dest) {
      if (obj <= 0 || dest <= 0) return;
      this.removeObj(obj);
      const oldChild = this.getChild(dest);
      this.setParent(obj, dest);
      this.setSibling(obj, oldChild);
      this.setChild(dest, obj);
    }

    getObjectName(obj) {
      if (obj <= 0) return '';
      const pt = this.getPropTableAddr(obj);
      if (!pt || pt >= this.mem.length) return '';
      const textWords = this.readU8(pt);
      if (textWords === 0) return '';
      return this.decodeZString(pt + 1).text;
    }

    getFirstPropAddr(obj) {
      const pt = this.getPropTableAddr(obj);
      if (!pt) return 0;
      const textWords = this.readU8(pt);
      return pt + 1 + textWords * 2;
    }

    readPropHeader(addr) {
      const b = this.readU8(addr);
      if (b === 0) return { propNum: 0, propLen: 0, dataAddr: 0, nextAddr: 0 };
      if (this.version <= 3) {
        const propNum = b & 0x1f;
        const propLen = (b >> 5) + 1;
        return { propNum, propLen, dataAddr: addr + 1, nextAddr: addr + 1 + propLen };
      }
      const propNum = b & 0x3f;
      if (b & 0x80) {
        const b2 = this.readU8(addr + 1);
        const propLen = (b2 & 0x3f) || 64;
        return { propNum, propLen, dataAddr: addr + 2, nextAddr: addr + 2 + propLen };
      }
      const propLen = b & 0x40 ? 2 : 1;
      return { propNum, propLen, dataAddr: addr + 1, nextAddr: addr + 1 + propLen };
    }

    getPropAddr(obj, prop) {
      if (obj <= 0) return 0;
      let addr = this.getFirstPropAddr(obj);
      let guard = 0;
      while (guard++ < 128) {
        const h = this.readPropHeader(addr);
        if (h.propNum === 0 || h.propNum < prop) return 0;
        if (h.propNum === prop) return h.dataAddr;
        addr = h.nextAddr;
      }
      return 0;
    }

    getProp(obj, prop) {
      if (obj <= 0) return 0;
      let addr = this.getFirstPropAddr(obj);
      let guard = 0;
      while (guard++ < 128) {
        const h = this.readPropHeader(addr);
        if (h.propNum === 0 || h.propNum < prop) break;
        if (h.propNum === prop) {
          return h.propLen === 1 ? this.readU8(h.dataAddr) : this.readU16(h.dataAddr);
        }
        addr = h.nextAddr;
      }
      // Default property value
      return this.readU16(this.objTableAddr + (prop - 1) * 2);
    }

    putProp(obj, prop, val) {
      if (obj <= 0) return;
      let addr = this.getFirstPropAddr(obj);
      let guard = 0;
      while (guard++ < 128) {
        const h = this.readPropHeader(addr);
        if (h.propNum === 0 || h.propNum < prop) return;
        if (h.propNum === prop) {
          if (h.propLen === 1) this.writeU8(h.dataAddr, val & 0xff);
          else this.writeU16(h.dataAddr, val);
          return;
        }
        addr = h.nextAddr;
      }
    }

    getNextProp(obj, prop) {
      if (obj <= 0) return 0;
      let addr = this.getFirstPropAddr(obj);
      if (prop === 0) {
        return this.readPropHeader(addr).propNum;
      }
      let guard = 0;
      while (guard++ < 128) {
        const h = this.readPropHeader(addr);
        if (h.propNum === 0) return 0;
        if (h.propNum === prop) {
          return this.readPropHeader(h.nextAddr).propNum;
        }
        addr = h.nextAddr;
      }
      return 0;
    }

    getPropLen(dataAddr) {
      if (dataAddr === 0) return 0;
      const b = this.readU8(dataAddr - 1);
      if (this.version <= 3) {
        return ((b >> 5) & 0x07) + 1;
      }
      if (b & 0x80) {
        return (b & 0x3f) || 64;
      }
      return b & 0x40 ? 2 : 1;
    }

    getChildren(obj) {
      const out = [];
      if (obj <= 0) return out;
      let cur = this.getChild(obj);
      let guard = 0;
      while (cur !== 0 && guard++ < 256) {
        out.push(cur);
        cur = this.getSibling(cur);
      }
      return out;
    }

    /* ---------- Live Introspection (Room, Score, Moves, Inventory) ---------- */
    getLiveGameInfo() {
      let locationId = 0;
      let locationName = '';
      let score = 0;
      let moves = 0;
      let isTimeGame = false;

      if (this.version <= 3) {
        locationId = this.readGlobal(0);
        locationName = this.getObjectName(locationId);
        score = toInt16(this.readGlobal(1));
        moves = this.readGlobal(2);
        isTimeGame = Boolean(this.mem[0x01] & 0x02);
      } else {
        // In v4/v5/v8, parse upper window status line first and infer room/player objects via globals
        let leftTitle = '';
        if (this.upperLines.length > 0 && this.upperLines[0].trim()) {
          const line0 = this.upperLines[0];
          const scoreMatch = line0.match(/Score:\s*(-?\d+)/i);
          const movesMatch = line0.match(/Moves:\s*(\d+)/i);
          if (scoreMatch) score = parseInt(scoreMatch[1], 10);
          if (movesMatch) moves = parseInt(movesMatch[1], 10);
          leftTitle = line0.split(/Score:|Time:/i)[0].trim();
        }
        const detected = this._detectV4RoomAndPlayer(leftTitle);
        locationId = detected.locationId;
        if (detected.playerObj) {
          this.detectedPlayerObj = detected.playerObj;
        }
        const locObjName = locationId > 0 ? this.getObjectName(locationId) : '';
        locationName = leftTitle || locObjName || '';
      }

      // Auto-detect player object (e.g. "cretin" in Zork I, "yourself", "adventurer", or v4+ heuristic)
      const playerObj = this._detectPlayerObject(locationId);
      const rawInv = [];
      if (playerObj) {
        for (const cid of this.getChildren(playerObj)) {
          const nm = this.getObjectName(cid);
          if (nm) {
            const sub = this.getChildren(cid)
              .map((sid) => ({ id: sid, name: this.getObjectName(sid) }))
              .filter((s) => s.name);
            rawInv.push({ id: cid, name: nm, hasChildren: sub.length > 0, children: sub });
          }
        }
      }

      // Direct objects in current room (excluding the player object, pronoun/abstract pseudo-objects, and room self-references)
      const rawRoom = [];
      const seenRoomIds = new Set();
      const seenRoomNames = new Set();
      const pseudoNameRe = /^(it|them|him|her|you|me|us|myself|yourself|himself|herself|themselves|ourselves|someone|somebody|something|nothing|everything|anything|name|pseudo)$/i;
      const genericWallRe = /^(?:north|south|east|west|northeast|northwest|southeast|southwest)\s+wall$/i;
      if (locationId > 0) {
        const locObjNameLower = (this.getObjectName(locationId) || '').trim().toLowerCase();
        for (const cid of this.getChildren(locationId)) {
          if (cid === playerObj) continue;
          seenRoomIds.add(cid);
          const nm = this.getObjectName(cid);
          const nmLower = nm.trim().toLowerCase();
          if (!nmLower || pseudoNameRe.test(nmLower) || (locObjNameLower && nmLower === locObjNameLower)) continue;
          seenRoomNames.add(nmLower);
          const sub = this.getChildren(cid)
            .filter((sid) => sid !== playerObj)
            .map((sid) => ({ id: sid, name: this.getObjectName(sid) }))
            .filter((s) => s.name && !pseudoNameRe.test(s.name.trim().toLowerCase()));
          rawRoom.push({ id: cid, name: nm, hasChildren: sub.length > 0, children: sub, isLocalGlobal: false });
        }

        // Also include shared Infocom LOCAL-GLOBALS linked via the room's P?GLOBAL property
        // (e.g. Zork II's "diamond shaped window", Zork I's "kitchen window", doors, stairs, wells, etc.)
        const lgCfg = this._getLocalGlobalConfig();
        if (lgCfg) {
          const pa = this.getPropAddr(locationId, lgCfg.propNum);
          if (pa) {
            const len = this.getPropLen(pa);
            const entrySize = this.version <= 3 ? 1 : 2;
            for (let i = 0; i + entrySize <= len; i += entrySize) {
              const gid = entrySize === 1 ? this.readU8(pa + i) : this.readU16(pa + i);
              if (gid <= 0 || gid === playerObj || seenRoomIds.has(gid)) continue;
              if (this.getParent(gid) !== lgCfg.containerId) continue;
              const nm = this.getObjectName(gid);
              const nmLower = nm.trim().toLowerCase();
              if (!nmLower || pseudoNameRe.test(nmLower) || genericWallRe.test(nmLower)) continue;
              if (seenRoomNames.has(nmLower) || (locObjNameLower && nmLower === locObjNameLower)) continue;
              seenRoomIds.add(gid);
              seenRoomNames.add(nmLower);
              rawRoom.push({ id: gid, name: nm, hasChildren: false, children: [], isLocalGlobal: true });
            }
          }
        }
      }

      // Compute concise dictionary-verified command names (single noun unless ambiguous among visible objects)
      const allVisible = [
        ...rawInv,
        ...rawRoom,
        ...rawInv.flatMap((o) => o.children),
        ...rawRoom.flatMap((o) => o.children)
      ];
      const nounCounts = {};
      for (const o of allVisible) {
        const shortNoun = this.getParsableName(o.name, false);
        o._shortNoun = shortNoun;
        nounCounts[shortNoun] = (nounCounts[shortNoun] || 0) + 1;
      }
      const semantic = this._getSemanticAttrs();
      const enrichFlags = (id) => ({
        isTakeable: semantic.takeAttr !== null ? this.testAttr(id, semantic.takeAttr) : null,
        isActor: semantic.actorAttr !== null ? this.testAttr(id, semantic.actorAttr) : false
      });

      const finalizeObj = (o) => ({
        id: o.id,
        name: o.name,
        cmdName: nounCounts[o._shortNoun] > 1 ? this.getParsableName(o.name, true) : o._shortNoun,
        ...enrichFlags(o.id),
        isLocalGlobal: Boolean(o.isLocalGlobal),
        hasChildren: o.hasChildren,
        children: o.children.map((c) => ({
          id: c.id,
          name: c.name,
          cmdName: nounCounts[c._shortNoun] > 1 ? this.getParsableName(c.name, true) : c._shortNoun,
          ...enrichFlags(c.id)
        }))
      });

      const inventory = rawInv.map(finalizeObj);
      const roomObjects = rawRoom.map(finalizeObj);

      this.lastKnownLocation = locationId;

      return {
        locationId,
        locationName: locationName || (locationId ? `Room #${locationId}` : 'Unknown'),
        score,
        moves,
        isTimeGame,
        playerObj,
        inventory,
        roomObjects,
        upperLines: this.upperLines.slice()
      };
    }

    /**
     * Auto-detect story-specific TAKEBIT and ACTORBIT attribute numbers from object table
     * statistics so classification works accurately across Infocom v3/v4/v5/v8 and Inform stories
     * without hardcoding game-specific bit indices.
     */
    _getSemanticAttrs() {
      if (this._semanticAttrs) return this._semanticAttrs;
      const maxObj = this.getMaxObjects();
      const maxAttr = this.version <= 3 ? 32 : 48;
      if (maxObj <= 0) {
        this._semanticAttrs = { takeAttr: null, actorAttr: null };
        return this._semanticAttrs;
      }

      const takePosRe = /\b(key|lamp|lantern|sword|leaflet|towel|screwdriver|toothbrush|coin|coins|book|bottle|rope|knife|letter|note|paper|bag|sack|box|ring|wand|gem|jewel|chalice|map|torch|scroll|guide|mail|wrench|pliers|glass|tool|gun|blaster|brochure|fluff|analgesic|device|watch)\b/i;
      const takeNegRe = /\b(door|window|wall|floor|ground|ceiling|sky|tree|house|river|lake|ocean|stairs|staircase|bed|chair|table|sign|plaque|ships|curtain|curtains|doormat|carpet|wallpaper|driver|guard|captain|barman|hostess|robot|troll|thief|cyclops|mr|mrs|ms|dr|yourself|self)\b/i;
      const actorPosRe = /\b(driver|guard|guards|captain|barman|bartender|hostess|robot|troll|thief|cyclops|wizard|gnome|sailor|soldier|waiter|clerk|pilot|police|policeman|officer|leader|mr|mrs|ms|dr|prof|president|king|queen|yourself|self|adventurer|cretin)\b/i;
      const actorNegRe = /\b(key|lamp|lantern|sword|leaflet|towel|screwdriver|toothbrush|coin|book|bottle|rope|knife|letter|note|bag|sack|box|ring|chalice|map|torch|scroll|guide|mail|wrench|pliers|wall|floor|ground|sky|tree|house|river|stairs|bed|chair|table|sign|plaque|curtains|doormat|door|window|room|hall|corridor|porch|kitchen|bedroom|cellar|attic|pub|lane)\b/i;

      const names = [];
      for (let id = 1; id <= maxObj; id++) {
        names[id] = this.getObjectName(id) || '';
      }

      const takeScores = [];
      const actorScores = [];
      for (let a = 0; a < maxAttr; a++) {
        let tp = 0, tn = 0, ap = 0, an = 0;
        for (let id = 1; id <= maxObj; id++) {
          if (!this.testAttr(id, a)) continue;
          const nm = names[id];
          if (!nm) continue;
          if (takePosRe.test(nm)) tp++;
          if (takeNegRe.test(nm)) tn++;
          if (actorPosRe.test(nm)) ap++;
          if (actorNegRe.test(nm)) an++;
        }
        takeScores.push({ a, tp, score: tp * 3 - tn * 5 });
        actorScores.push({ a, ap, score: ap * 4 - an * 5 });
      }

      takeScores.sort((x, y) => y.score - x.score);
      actorScores.sort((x, y) => y.score - x.score);

      const t0 = takeScores[0];
      const t1 = takeScores[1] || { score: -Infinity };
      const a0 = actorScores[0];
      const a1 = actorScores[1] || { score: -Infinity };

      const takeAttr = t0 && t0.tp >= 3 && t0.score >= 9 && t0.score > t1.score * 1.25 ? t0.a : null;
      const actorAttr = a0 && a0.ap >= 3 && a0.score >= 10 && a0.score > a1.score * 1.5 && a0.a !== takeAttr ? a0.a : null;

      this._semanticAttrs = { takeAttr, actorAttr };
      return this._semanticAttrs;
    }

    /**
     * Auto-detect Infocom's LOCAL-GLOBALS container and room P?GLOBAL property
     * (unnamed container nested inside GLOBAL-OBJECTS whose children are listed in
     * a single property across many rooms) without hardcoding game-specific IDs.
     */
    _getLocalGlobalConfig() {
      if (this._localGlobalCfg !== undefined) return this._localGlobalCfg;
      const maxObj = this.getMaxObjects();
      if (maxObj <= 0) {
        this._localGlobalCfg = null;
        return null;
      }
      const entrySize = this.version <= 3 ? 1 : 2;
      const hits = new Map(); // "propNum:parentId" -> count of rooms

      for (let r = 1; r <= maxObj; r++) {
        if (this.getParent(r) === 0) continue;
        let addr = this.getFirstPropAddr(r);
        let guard = 0;
        while (guard++ < 64) {
          const h = this.readPropHeader(addr);
          if (h.propNum === 0) break;
          if (h.propLen >= entrySize && h.propLen % entrySize === 0 && h.propLen <= entrySize * 20) {
            let commonParent = -1;
            let ok = true;
            for (let i = 0; i < h.propLen; i += entrySize) {
              const oid = entrySize === 1 ? this.readU8(h.dataAddr + i) : this.readU16(h.dataAddr + i);
              if (oid <= 0 || oid > maxObj) { ok = false; break; }
              const p = this.getParent(oid);
              if (p <= 0) { ok = false; break; }
              if (commonParent === -1) commonParent = p;
              else if (commonParent !== p) { ok = false; break; }
            }
            if (ok && commonParent > 0 && this.getParent(commonParent) > 0 && !this.getObjectName(commonParent)) {
              const key = `${h.propNum}:${commonParent}`;
              hits.set(key, (hits.get(key) || 0) + 1);
            }
          }
          addr = h.nextAddr;
        }
      }

      let bestKey = null;
      let bestCount = 0;
      for (const [k, cnt] of hits.entries()) {
        if (cnt > bestCount) {
          bestCount = cnt;
          bestKey = k;
        }
      }
      if (bestKey && bestCount >= 5) {
        const [propNum, containerId] = bestKey.split(':').map(Number);
        this._localGlobalCfg = { propNum, containerId };
      } else {
        this._localGlobalCfg = null;
      }
      return this._localGlobalCfg;
    }

    _getGlobalObjectRefs() {
      const refs = new Map();
      const maxObj = this.getMaxObjects();
      if (maxObj <= 0) return refs;
      for (let g = 0; g < 240; g++) {
        const addr = this.globalsAddr + g * 2;
        if (addr + 1 >= this.staticMem || addr + 1 >= this.mem.length) break;
        const v = this.readU16(addr);
        if (v > 0 && v <= maxObj) {
          refs.set(v, (refs.get(v) || 0) + 1);
        }
      }
      return refs;
    }

    _getRoomDescendants(rootId, maxDepth = 2) {
      const out = [];
      if (!rootId || rootId <= 0) return out;
      const seen = new Set([rootId]);
      const queue = [{ id: rootId, depth: 0 }];
      while (queue.length > 0) {
        const { id, depth } = queue.shift();
        if (depth >= maxDepth) continue;
        for (const cid of this.getChildren(id)) {
          if (seen.has(cid)) continue;
          seen.add(cid);
          out.push({ id: cid, depth: depth + 1 });
          queue.push({ id: cid, depth: depth + 1 });
        }
      }
      return out;
    }

    _isDescendantOf(objId, ancestorId, maxDepth = 3) {
      if (!objId || !ancestorId || objId <= 0 || ancestorId <= 0) return false;
      let cur = this.getParent(objId);
      for (let d = 0; d < maxDepth && cur > 0; d++) {
        if (cur === ancestorId) return true;
        cur = this.getParent(cur);
      }
      return false;
    }

    _detectV4RoomAndPlayer(leftTitle) {
      const refs = this._getGlobalObjectRefs();
      const titleLower = (leftTitle || '').trim().toLowerCase();
      const prefixLower = titleLower.includes(',') ? titleLower.split(',')[0].trim() : '';
      const isDarkTitle = titleLower === 'darkness' || titleLower === 'pitch black';
      const playerNamedRe = /^(cretin|adventurer|yourself|self|player|you|me|protagonist)$/i;
      const playerGenericRe = /^(cretin|adventurer|yourself|self|player|you|me|protagonist|it)$/i;

      let locationId = 0;
      let playerObj = this.detectedPlayerObj || null;

      // 1. Classic G00 check (only accept if it matches upper-window title or there is no title)
      const g0 = this.readGlobal(0);
      const maxObj = this.getMaxObjects();
      if (g0 > 0 && g0 <= maxObj) {
        const g0Name = (this.getObjectName(g0) || '').trim().toLowerCase();
        if (g0Name && (!titleLower || isDarkTitle || g0Name === titleLower || (prefixLower && g0Name === prefixLower))) {
          locationId = g0;
        }
      }

      // 2. Match upper-window status title against global-referenced objects
      if (!locationId && titleLower && !isDarkTitle) {
        const pickByTitle = (needle) => {
          let bestId = 0;
          let bestScore = -1;
          for (const [id, cnt] of refs.entries()) {
            const nm = (this.getObjectName(id) || '').trim().toLowerCase();
            if (nm !== needle) continue;
            const hasParent = this.getParent(id) > 0 ? 1 : 0;
            const childCount = this.getChildren(id).length;
            const score = cnt * 100 + hasParent * 25 + Math.min(childCount, 20);
            if (score > bestScore) {
              bestScore = score;
              bestId = id;
            }
          }
          return bestId;
        };
        locationId = pickByTitle(titleLower) || (prefixLower ? pickByTitle(prefixLower) : 0);
      }

      // 3. Walk parent chain of already-detected player object (handles "Darkness" or renamed rooms)
      if (!locationId && playerObj) {
        let cur = this.getParent(playerObj);
        for (let d = 0; d < 3 && cur > 0; d++) {
          if (refs.get(cur) >= 1 && this.getParent(cur) > 0) {
            locationId = cur;
            break;
          }
          cur = this.getParent(cur);
        }
      }

      // 4. Cold-start structural heuristic: find (room, player) pair where both are multi-global objects
      //    and player sits inside room (depth 1-2, e.g. standing or inside a bed/vehicle).
      if (!locationId) {
        let bestPairScore = -1;
        for (const [candRoom, roomRefs] of refs.entries()) {
          if (roomRefs < 2) continue;
          if (this.getParent(candRoom) === 0) continue; // Skip top-level containers like GLOBAL-OBJECTS
          const roomName = (this.getObjectName(candRoom) || '').trim();
          if (!roomName) continue;
          for (const { id: descId, depth } of this._getRoomDescendants(candRoom, 2)) {
            const pRefs = refs.get(descId) || 0;
            if (pRefs < 2) continue;
            const pName = (this.getObjectName(descId) || '').trim();
            if (!playerGenericRe.test(pName) && pName !== '') continue;
            const namedBonus = playerNamedRe.test(pName) ? 50 : 0;
            const score = (roomRefs + pRefs) * 10 + namedBonus + (depth === 1 ? 5 : 0);
            if (score > bestPairScore) {
              bestPairScore = score;
              locationId = candRoom;
              playerObj = descId;
            }
          }
        }
      }

      // 5. Fallback to last known room if still unresolved
      if (!locationId && this.lastKnownLocation > 0) {
        locationId = this.lastKnownLocation;
      }

      // Resolve player object inside locationId (supports depth 2 for vehicles/beds)
      if (locationId > 0) {
        const keepCurrent =
          playerObj &&
          playerObj !== locationId &&
          (this.getParent(playerObj) === locationId || this._isDescendantOf(playerObj, locationId, 2));

        if (!keepCurrent) {
          const descs = this._getRoomDescendants(locationId, 2);
          let found = null;
          // Prefer classic player names first
          for (const { id } of descs) {
            const nm = (this.getObjectName(id) || '').trim();
            if (playerNamedRe.test(nm)) {
              found = id;
              break;
            }
          }
          // Otherwise pick a multi-global generic/unnamed object (e.g. "it" PROTAGONIST in Hitchhiker's Guide)
          if (!found) {
            let bestScore = -1;
            for (const { id, depth } of descs) {
              const pRefs = refs.get(id) || 0;
              if (pRefs < 2) continue;
              const nm = (this.getObjectName(id) || '').trim();
              if (!playerGenericRe.test(nm) && nm !== '') continue;
              const score = pRefs * 10 + (nm.toLowerCase() === 'it' ? 15 : 0) + (depth === 1 ? 5 : 0);
              if (score > bestScore) {
                bestScore = score;
                found = id;
              }
            }
          }
          playerObj = found;
        }
      }

      return { locationId, playerObj };
    }

    _detectPlayerObject(locationId) {
      if (!locationId || locationId <= 0) return this.detectedPlayerObj;
      const children = this.getChildren(locationId);
      // If previously detected player object is still in the current room (or in a vehicle/bed inside it), keep it!
      if (
        this.detectedPlayerObj &&
        (children.includes(this.detectedPlayerObj) || this._isDescendantOf(this.detectedPlayerObj, locationId, 2))
      ) {
        return this.detectedPlayerObj;
      }
      // Look for classic Infocom / Inform player object names
      const playerPatterns = /^(cretin|adventurer|yourself|self|player|you|me|protagonist)$/i;
      for (const cid of children) {
        const nm = this.getObjectName(cid).trim();
        if (playerPatterns.test(nm)) {
          this.detectedPlayerObj = cid;
          return cid;
        }
      }
      // If we changed rooms and an object followed us from the old room, that's the player!
      if (this.lastKnownLocation && this.lastKnownLocation !== locationId && this.detectedPlayerObj) {
        if (
          this.getParent(this.detectedPlayerObj) === locationId ||
          this._isDescendantOf(this.detectedPlayerObj, locationId, 2)
        ) {
          return this.detectedPlayerObj;
        }
      }
      return this.detectedPlayerObj;
    }

    /**
     * Convert a Z-Machine object's display name (e.g. "small mailbox", "coiled rope",
     * "pair of candles", "clove of garlic") into a command phrase guaranteed to use words
     * present in this story file's own dictionary.
     * When `includeAdjective` is false (default), returns the concise head noun ("mailbox", "rope");
     * when true (used to disambiguate e.g. "red button" vs "blue button"), keeps up to 2 words.
     */
    getParsableName(objName, includeAdjective = false) {
      if (!objName) return '';
      const maxWords = includeAdjective ? 2 : 1;
      const stopWords = new Set([
        'a', 'an', 'the', 'of', 'some', 'any', 'with', 'in', 'on', 'at', 'by', 'for', 'to', 'and', 'or', 'but',
        'from', 'into', 'onto', 'out', 'off', 'up', 'down', 'about', 'without',
        'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
        'do', 'does', 'did', "don't", "doesn't", "didn't",
        'have', 'has', 'had', 'can', "can't", 'could', 'will', "won't", 'would', 'should', 'shall', 'not', 'no',
        'it', 'its', 'this', 'that', 'these', 'those',
        'what', 'which', 'who', 'whom', 'whose', 'where', 'when', 'why', 'how',
        'you', 'your', 'yours', 'me', 'my', 'mine', 'he', 'him', 'his', 'she', 'her', 'hers',
        'we', 'us', 'our', 'ours', 'they', 'them', 'their', 'theirs'
      ]);
      const clauseStarters = new Set([
        'which', 'that', 'who', 'whom', 'whose', 'where', 'when',
        'your', 'my', 'his', 'her', 'their', 'our',
        'you', 'me', 'he', 'she', 'we', 'they',
        'is', 'was', 'are', 'were', "don't", "doesn't", "didn't", "can't", "won't"
      ]);
      const tokenize = (segment) =>
        segment
          .toLowerCase()
          .replace(/[^a-z0-9\s'-]/g, ' ')
          .split(/\s+/)
          .filter(Boolean);
      const cleanWords = (segment) => tokenize(segment).filter((w) => !stopWords.has(w));
      const extractHeadWords = (segment) => {
        const tokens = tokenize(segment);
        const head = [];
        for (const w of tokens) {
          if (head.length > 0 && clauseStarters.has(w)) break;
          if (!stopWords.has(w)) head.push(w);
        }
        return head;
      };

      // Handle phrases like "pair of candles", "clove of garlic", "pile of leaves"
      const ofParts = objName.toLowerCase().split(/\bof\b/);
      if (ofParts.length > 1) {
        const afterOf = cleanWords(ofParts[ofParts.length - 1]).filter((w) => this.lookupDictionary(w) !== 0);
        if (afterOf.length > 0) return afterOf.slice(-maxWords).join(' ');
        const beforeOf = cleanWords(ofParts[0]).filter((w) => this.lookupDictionary(w) !== 0);
        if (beforeOf.length > 0) return beforeOf.slice(-maxWords).join(' ');
      }

      const headWords = extractHeadWords(objName);
      const headDictWords = headWords.filter((w) => this.lookupDictionary(w) !== 0);
      if (headDictWords.length > 0) {
        return headDictWords.slice(-maxWords).join(' ');
      }

      const words = cleanWords(objName);
      if (words.length > 0) {
        const dictWords = words.filter((w) => this.lookupDictionary(w) !== 0);
        if (dictWords.length > 0) {
          return dictWords.slice(-maxWords).join(' ');
        }
        return words[words.length - 1];
      }
      return objName.trim().toLowerCase();
    }

    /* ---------- Z-Character Text Decoding ---------- */
    zsciiToChar(code) {
      if (code === 0) return '';
      if (code === 13) return '\n';
      if (code >= 32 && code <= 126) return String.fromCharCode(code);
      if (code >= 155 && code < 155 + ZSCII_EXTRA.length) {
        return ZSCII_EXTRA[code - 155];
      }
      return '';
    }

    decodeZString(startAddr, allowAbbrev = true) {
      let addr = startAddr;
      const zchars = [];
      let guard = 0;

      while (guard++ < 4096) {
        const w = this.readU16(addr);
        addr += 2;
        zchars.push((w >> 10) & 0x1f);
        zchars.push((w >> 5) & 0x1f);
        zchars.push(w & 0x1f);
        if (w & 0x8000) break;
      }

      let out = '';
      let alphabet = 0; // 0=A0, 1=A1, 2=A2
      let abbrevBank = 0; // 0=none, 1..3
      let zsciiState = 0; // 0=none, 1=awaiting hi, 2=awaiting lo
      let zsciiHi = 0;

      for (let i = 0; i < zchars.length; i++) {
        const z = zchars[i];

        if (zsciiState === 1) {
          zsciiHi = z;
          zsciiState = 2;
          continue;
        }
        if (zsciiState === 2) {
          const code = (zsciiHi << 5) | z;
          out += this.zsciiToChar(code);
          zsciiState = 0;
          alphabet = 0;
          continue;
        }

        if (abbrevBank !== 0) {
          const idx = 32 * (abbrevBank - 1) + z;
          abbrevBank = 0;
          if (allowAbbrev && this.abbrevAddr) {
            const wordAddr = this.readU16(this.abbrevAddr + idx * 2);
            out += this.decodeZString(wordAddr * 2, false).text;
          }
          alphabet = 0;
          continue;
        }

        if (z === 0) {
          out += ' ';
          alphabet = 0;
        } else if (z >= 1 && z <= 3 && this.version >= 3) {
          abbrevBank = z;
        } else if (z === 4) {
          alphabet = 1;
        } else if (z === 5) {
          alphabet = 2;
        } else if (alphabet === 2 && z === 6) {
          zsciiState = 1;
        } else if (z >= 6) {
          const idx = z - 6;
          if (alphabet === 0) out += A0[idx] || '';
          else if (alphabet === 1) out += A1[idx] || '';
          else out += A2[idx] || '';
          alphabet = 0;
        }
      }

      return { text: out, nextAddr: addr };
    }

    /* ---------- Dictionary Encoding & Tokenization ---------- */
    encodeDictWord(word) {
      const maxZ = this.version <= 3 ? 6 : 9;
      const zchars = [];

      for (let i = 0; i < word.length && zchars.length < maxZ; i++) {
        const ch = word[i];
        const a0Idx = A0.indexOf(ch);
        if (a0Idx !== -1) {
          zchars.push(a0Idx + 6);
        } else {
          const a2Idx = A2.indexOf(ch, 2); // indices 2..25 correspond to zchars 8..31
          if (a2Idx !== -1) {
            zchars.push(5);
            zchars.push(a2Idx + 6);
          } else {
            const code = ch.charCodeAt(0) & 0x3ff;
            zchars.push(5);
            zchars.push(6);
            zchars.push((code >> 5) & 0x1f);
            zchars.push(code & 0x1f);
          }
        }
      }

      while (zchars.length < maxZ) zchars.push(5);

      const wordCount = maxZ / 3;
      const out = new Uint8Array(wordCount * 2);
      for (let w = 0; w < wordCount; w++) {
        let val = (zchars[w * 3] << 10) | (zchars[w * 3 + 1] << 5) | zchars[w * 3 + 2];
        if (w === wordCount - 1) val |= 0x8000;
        out[w * 2] = (val >> 8) & 0xff;
        out[w * 2 + 1] = val & 0xff;
      }
      return out;
    }

    lookupDictionary(word, dictAddr = this.dictAddr) {
      if (!dictAddr) return 0;
      const encoded = this.encodeDictWord(word);
      const cmpLen = encoded.length;
      const sepCount = this.readU8(dictAddr);
      const entryLen = this.readU8(dictAddr + 1 + sepCount);
      const rawCount = toInt16(this.readU16(dictAddr + 2 + sepCount));
      const sorted = rawCount >= 0;
      const numEntries = Math.abs(rawCount);
      const base = dictAddr + 4 + sepCount;

      const compareAt = (idx) => {
        const a = base + idx * entryLen;
        for (let i = 0; i < cmpLen; i++) {
          const diff = encoded[i] - this.readU8(a + i);
          if (diff !== 0) return diff;
        }
        return 0;
      };

      if (sorted) {
        let lo = 0;
        let hi = numEntries - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const cmp = compareAt(mid);
          if (cmp === 0) return base + mid * entryLen;
          if (cmp < 0) hi = mid - 1;
          else lo = mid + 1;
        }
        return 0;
      }

      for (let i = 0; i < numEntries; i++) {
        if (compareAt(i) === 0) return base + i * entryLen;
      }
      return 0;
    }

    tokenise(textAddr, parseAddr, dictAddr = this.dictAddr, flag = false) {
      if (!parseAddr) return;
      const maxTokens = this.readU8(parseAddr);
      if (maxTokens === 0) return;

      // Read text from textAddr
      let textStart;
      let textStr = '';
      if (this.version <= 4) {
        textStart = 1;
        let p = textAddr + 1;
        while (p < this.mem.length) {
          const b = this.readU8(p++);
          if (b === 0) break;
          textStr += String.fromCharCode(b);
        }
      } else {
        textStart = 2;
        const len = this.readU8(textAddr + 1);
        for (let i = 0; i < len; i++) {
          textStr += String.fromCharCode(this.readU8(textAddr + 2 + i));
        }
      }

      // Read separator characters from dictionary
      const seps = new Set();
      if (dictAddr) {
        const sepCount = this.readU8(dictAddr);
        for (let i = 0; i < sepCount; i++) {
          seps.add(String.fromCharCode(this.readU8(dictAddr + 1 + i)));
        }
      }

      // Split into tokens with positions
      const tokens = [];
      let i = 0;
      while (i < textStr.length && tokens.length < maxTokens) {
        const ch = textStr[i];
        if (ch === ' ') {
          i++;
          continue;
        }
        if (seps.has(ch)) {
          tokens.push({ word: ch, pos: textStart + i, len: 1 });
          i++;
          continue;
        }
        const start = i;
        while (i < textStr.length && textStr[i] !== ' ' && !seps.has(textStr[i])) {
          i++;
        }
        tokens.push({
          word: textStr.slice(start, i),
          pos: textStart + start,
          len: i - start
        });
      }

      this.writeU8(parseAddr + 1, tokens.length);
      for (let t = 0; t < tokens.length; t++) {
        const tok = tokens[t];
        const dictEntry = this.lookupDictionary(tok.word, dictAddr);
        const slot = parseAddr + 2 + t * 4;
        if (!flag || dictEntry !== 0) {
          this.writeU16(slot, dictEntry);
          this.writeU8(slot + 2, tok.len);
          this.writeU8(slot + 3, tok.pos);
        }
      }
    }

    /* ---------- Output Streams & Windows ---------- */
    printText(str) {
      // Stream 3 (memory capture) overrides Stream 1
      if (this.stream3Stack.length > 0) {
        const top = this.stream3Stack[this.stream3Stack.length - 1];
        for (let i = 0; i < str.length; i++) {
          const code = str[i] === '\n' ? 13 : str.charCodeAt(i) & 0xff;
          this.writeU8(top.tableAddr + 2 + top.count, code);
          top.count += 1;
        }
        return;
      }

      if (!this.outputStream1) return;

      if (this.currentWindow === 1) {
        this._writeUpperWindow(str);
      } else {
        this.outputBuffer += str;
      }
    }

    _writeUpperWindow(str) {
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === '\n') {
          this.cursorRow += 1;
          this.cursorCol = 1;
          continue;
        }
        const r = Math.max(0, this.cursorRow - 1);
        while (this.upperLines.length <= r) this.upperLines.push('');
        let line = this.upperLines[r];
        const c = Math.max(0, this.cursorCol - 1);
        if (line.length < c) line = line.padEnd(c, ' ');
        this.upperLines[r] = line.slice(0, c) + ch + line.slice(c + 1);
        this.cursorCol += 1;
      }
    }

    flushOutput() {
      if (this.outputBuffer.length > 0) {
        const text = this.outputBuffer;
        this.outputBuffer = '';
        if (this.cb.onOutput) this.cb.onOutput(text);
      }
    }

    /* ---------- Call / Return / Branch / Store Helpers ---------- */
    fetchByte() {
      return this.mem[this.pc++] || 0;
    }

    fetchWord() {
      const hi = this.mem[this.pc++] || 0;
      const lo = this.mem[this.pc++] || 0;
      return (hi << 8) | lo;
    }

    storeResult(val) {
      const storeVar = this.fetchByte();
      this.writeVar(storeVar, val);
    }

    branch(condition) {
      const b1 = this.fetchByte();
      const branchOnTrue = (b1 & 0x80) !== 0;
      let offset;
      if (b1 & 0x40) {
        offset = b1 & 0x3f;
      } else {
        const b2 = this.fetchByte();
        offset = ((b1 & 0x3f) << 8) | b2;
        if (offset & 0x2000) offset -= 0x4000;
      }

      if (Boolean(condition) === branchOnTrue) {
        if (offset === 0) this.doReturn(0);
        else if (offset === 1) this.doReturn(1);
        else this.pc = this.pc + offset - 2;
      }
    }

    doCall(packedAddr, args, hasStore) {
      const storeVar = hasStore ? this.fetchByte() : null;
      if (packedAddr === 0) {
        if (storeVar !== null) this.writeVar(storeVar, 0);
        return;
      }

      let routineAddr = this.unpackAddr(packedAddr);
      const numLocals = this.readU8(routineAddr++);
      const locals = new Uint16Array(15);

      if (this.version <= 4) {
        for (let i = 0; i < numLocals; i++) {
          locals[i] = this.readU16(routineAddr);
          routineAddr += 2;
        }
      }
      for (let i = 0; i < args.length && i < numLocals; i++) {
        locals[i] = toUint16(args[i]);
      }

      this.callStack.push({
        returnPC: this.pc,
        storeVar,
        locals,
        evalStack: [],
        argCount: args.length
      });
      this.pc = routineAddr;
    }

    doReturn(val) {
      if (this.callStack.length <= 1) {
        this.halted = true;
        this.running = false;
        return;
      }
      const popped = this.callStack.pop();
      this.pc = popped.returnPC;
      if (popped.storeVar !== null) {
        this.writeVar(popped.storeVar, val);
      }
    }

    /* ---------- Save / Restore / Undo Snapshots ---------- */
    createSnapshot(savePoint = 'prompt') {
      const dynamicBytes = Array.from(this.mem.slice(0, this.staticMem));
      const frames = this.callStack.map((f) => ({
        returnPC: f.returnPC,
        storeVar: f.storeVar,
        locals: Array.from(f.locals),
        evalStack: f.evalStack.slice(),
        argCount: f.argCount
      }));
      return {
        signature: this.getStorySignature(),
        savePoint,
        pc: this.pc,
        dynamicBytes,
        frames,
        upperHeight: this.upperHeight,
        upperLines: this.upperLines.slice(),
        currentWindow: this.currentWindow,
        detectedPlayerObj: this.detectedPlayerObj,
        waitingFor: this.waitingFor ? { ...this.waitingFor } : null
      };
    }

    restoreSnapshot(snap) {
      if (!snap || snap.signature !== this.getStorySignature()) {
        return false;
      }
      if (snap.dynamicBytes.length !== this.staticMem) {
        return false;
      }
      // Preserve flags2 bits 0 and 1 across restore per spec
      const savedFlags2 = this.readU16(0x10);
      this.mem.set(snap.dynamicBytes, 0);
      this.writeU16(0x10, (this.readU16(0x10) & ~0x03) | (savedFlags2 & 0x03));
      this.configureHeader();

      this.pc = snap.pc;
      this.callStack = snap.frames.map((f) => ({
        returnPC: f.returnPC,
        storeVar: f.storeVar,
        locals: Uint16Array.from(f.locals),
        evalStack: f.evalStack.slice(),
        argCount: f.argCount
      }));
      this.upperHeight = snap.upperHeight || 0;
      this.upperLines = (snap.upperLines || []).slice();
      this.currentWindow = snap.currentWindow || 0;
      this.detectedPlayerObj = snap.detectedPlayerObj || null;
      this.waitingFor = snap.waitingFor ? { ...snap.waitingFor } : null;
      this.halted = false;
      this.running = true;
      return true;
    }

    /**
     * Restore a snapshot from outside an in-game `restore` opcode (e.g. Load after quit
     * or .zsave.json import) and resume execution back to the next input prompt if the
     * snapshot was captured inside an in-game `save` opcode.
     */
    resumeRestoredSnapshot(snap) {
      if (!this.restoreSnapshot(snap)) return false;
      const isPromptSnap = snap.savePoint === 'prompt' || Boolean(snap.waitingFor);
      if (!isPromptSnap) {
        if (this.version <= 4) {
          this.branch(true);
        } else if (snap.extSaveStoreVar !== undefined && snap.extSaveStoreVar !== null) {
          this.writeVar(snap.extSaveStoreVar, 2);
        }
        this.run();
      } else if (this.cb.onStatusUpdate) {
        this.cb.onStatusUpdate(this.getLiveGameInfo());
      }
      return true;
    }

    verifyChecksum() {
      const rawLen = this.readU16(0x1a);
      const mult = this.version <= 3 ? 2 : this.version <= 5 ? 4 : 8;
      const len = rawLen ? Math.min(rawLen * mult, this.originalStory.length) : this.originalStory.length;
      let sum = 0;
      for (let i = 0x40; i < len; i++) {
        sum = (sum + this.originalStory[i]) & 0xffff;
      }
      return sum === this.checksum;
    }

    /* ---------- Random Number Generator ---------- */
    random(rangeSigned) {
      if (rangeSigned <= 0) {
        if (rangeSigned === 0) {
          this.rngPredictable = false;
          this.rngState = (Date.now() & 0x7fffffff) || 1234567;
        } else {
          this.rngPredictable = true;
          this.rngState = Math.abs(rangeSigned) || 1;
        }
        return 0;
      }
      if (this.rngPredictable) {
        this.rngState = (this.rngState * 1103515245 + 12345) & 0x7fffffff;
        return (this.rngState % rangeSigned) + 1;
      }
      return Math.floor(Math.random() * rangeSigned) + 1;
    }

    /* ---------- Main Execution Loop ---------- */
    run(maxSteps = 250000) {
      let steps = 0;
      while (this.running && !this.waitingFor && !this.halted && steps++ < maxSteps) {
        this.step();
      }
      this.flushOutput();
      if (this.cb.onStatusUpdate) {
        this.cb.onStatusUpdate(this.getLiveGameInfo());
      }
      return {
        waitingFor: this.waitingFor ? this.waitingFor.kind : null,
        halted: this.halted
      };
    }

    submitInput(line) {
      if (!this.waitingFor) return null;

      if (this.waitingFor.kind === 'read_char') {
        const ch = (line && line.length > 0 && line !== '\n' && line !== '\r') ? line.charCodeAt(0) : 13;
        const storeVar = this.waitingFor.storeVar;
        this.waitingFor = null;
        this.writeVar(storeVar, ch);
        return this.run();
      }

      if (this.waitingFor.kind === 'read') {
        const { textAddr, parseAddr, storeVar } = this.waitingFor;
        this.waitingFor = null;

        const clean = (line || '').toLowerCase();
        const maxLen = this.readU8(textAddr);

        if (this.version <= 4) {
          const clipped = clean.slice(0, Math.max(0, maxLen));
          for (let i = 0; i < clipped.length; i++) {
            this.writeU8(textAddr + 1 + i, clipped.charCodeAt(i) & 0x7f);
          }
          this.writeU8(textAddr + 1 + clipped.length, 0);
          if (parseAddr) this.tokenise(textAddr, parseAddr);
        } else {
          const clipped = clean.slice(0, maxLen);
          this.writeU8(textAddr + 1, clipped.length);
          for (let i = 0; i < clipped.length; i++) {
            this.writeU8(textAddr + 2 + i, clipped.charCodeAt(i) & 0x7f);
          }
          if (parseAddr) this.tokenise(textAddr, parseAddr);
          if (storeVar !== null) this.writeVar(storeVar, 13);
        }

        return this.run();
      }
      return null;
    }

    /* ---------- Instruction Decoder & Executor ---------- */
    readOperand(type) {
      if (type === 0) return this.fetchWord();
      if (type === 1) return this.fetchByte();
      if (type === 2) return this.readVar(this.fetchByte());
      return null;
    }

    readVarOperands(typeByte) {
      const ops = [];
      for (let shift = 6; shift >= 0; shift -= 2) {
        const t = (typeByte >> shift) & 0x03;
        if (t === 3) break;
        ops.push(this.readOperand(t));
      }
      return ops;
    }

    step() {
      const op = this.fetchByte();

      // EXTENDED form (v5+): 0xBE
      if (op === 0xbe && this.version >= 5) {
        const extOp = this.fetchByte();
        const types = this.fetchByte();
        const ops = this.readVarOperands(types);
        this.execEXT(extOp, ops);
        return;
      }

      // VARIABLE form: 0xC0..0xFF
      if (op >= 0xc0) {
        const isVar = (op & 0x20) !== 0;
        const code = op & 0x1f;
        let ops;
        // call_vs2 (12) and call_vn2 (26) take TWO operand-type bytes (up to 8 args!)
        if (isVar && (code === 12 || code === 26)) {
          const t1 = this.fetchByte();
          const t2 = this.fetchByte();
          ops = this.readVarOperands(t1);
          if (ops.length === 4) {
            ops = ops.concat(this.readVarOperands(t2));
          }
        } else {
          ops = this.readVarOperands(this.fetchByte());
        }

        if (isVar) this.execVAR(code, ops);
        else this.exec2OP(code, ops);
        return;
      }

      // SHORT form: 0x80..0xBF
      if (op >= 0x80) {
        const type = (op >> 4) & 0x03;
        const code = op & 0x0f;
        if (type === 3) {
          this.exec0OP(code);
        } else {
          const operand = this.readOperand(type);
          this.exec1OP(code, operand);
        }
        return;
      }

      // LONG form (2OP): 0x00..0x7F
      const code = op & 0x1f;
      const t1 = (op & 0x40) ? 2 : 1;
      const t2 = (op & 0x20) ? 2 : 1;
      const a = this.readOperand(t1);
      const b = this.readOperand(t2);
      this.exec2OP(code, [a, b]);
    }

    /* ---------- 2OP Opcodes ---------- */
    exec2OP(code, ops) {
      const a = ops[0] || 0;
      const b = ops[1] || 0;

      switch (code) {
        case 1: { // je
          let eq = false;
          for (let i = 1; i < ops.length; i++) {
            if (a === ops[i]) { eq = true; break; }
          }
          this.branch(eq);
          break;
        }
        case 2: // jl
          this.branch(toInt16(a) < toInt16(b));
          break;
        case 3: // jg
          this.branch(toInt16(a) > toInt16(b));
          break;
        case 4: { // dec_chk
          const val = toInt16(this.readVar(a, true)) - 1;
          this.writeVar(a, val, true);
          this.branch(val < toInt16(b));
          break;
        }
        case 5: { // inc_chk
          const val = toInt16(this.readVar(a, true)) + 1;
          this.writeVar(a, val, true);
          this.branch(val > toInt16(b));
          break;
        }
        case 6: // jin
          this.branch(this.getParent(a) === b);
          break;
        case 7: // test
          this.branch((a & b) === b);
          break;
        case 8: // or
          this.storeResult(a | b);
          break;
        case 9: // and
          this.storeResult(a & b);
          break;
        case 10: // test_attr
          this.branch(this.testAttr(a, b));
          break;
        case 11: // set_attr
          this.setAttr(a, b);
          break;
        case 12: // clear_attr
          this.clearAttr(a, b);
          break;
        case 13: // store
          this.writeVar(a, b, true);
          break;
        case 14: // insert_obj
          this.insertObj(a, b);
          break;
        case 15: // loadw
          this.storeResult(this.readU16(toUint16(a + 2 * toInt16(b))));
          break;
        case 16: // loadb
          this.storeResult(this.readU8(toUint16(a + toInt16(b))));
          break;
        case 17: // get_prop
          this.storeResult(this.getProp(a, b));
          break;
        case 18: // get_prop_addr
          this.storeResult(this.getPropAddr(a, b));
          break;
        case 19: // get_next_prop
          this.storeResult(this.getNextProp(a, b));
          break;
        case 20: // add
          this.storeResult(toInt16(a) + toInt16(b));
          break;
        case 21: // sub
          this.storeResult(toInt16(a) - toInt16(b));
          break;
        case 22: // mul
          this.storeResult(toInt16(a) * toInt16(b));
          break;
        case 23: { // div
          const sb = toInt16(b);
          this.storeResult(sb === 0 ? 0 : Math.trunc(toInt16(a) / sb));
          break;
        }
        case 24: { // mod
          const sb = toInt16(b);
          this.storeResult(sb === 0 ? 0 : toInt16(a) % sb);
          break;
        }
        case 25: // call_2s
          this.doCall(a, [b], true);
          break;
        case 26: // call_2n
          this.doCall(a, [b], false);
          break;
        case 27: // set_colour
          break;
        case 28: { // throw
          const targetDepth = b;
          while (this.callStack.length > targetDepth) {
            this.callStack.pop();
          }
          this.doReturn(a);
          break;
        }
        default:
          throw new Error(`Unknown 2OP opcode ${code} at PC 0x${this.pc.toString(16)}`);
      }
    }

    /* ---------- 1OP Opcodes ---------- */
    exec1OP(code, a) {
      switch (code) {
        case 0: // jz
          this.branch(a === 0);
          break;
        case 1: { // get_sibling
          const sib = this.getSibling(a);
          this.storeResult(sib);
          this.branch(sib !== 0);
          break;
        }
        case 2: { // get_child
          const ch = this.getChild(a);
          this.storeResult(ch);
          this.branch(ch !== 0);
          break;
        }
        case 3: // get_parent
          this.storeResult(this.getParent(a));
          break;
        case 4: // get_prop_len
          this.storeResult(this.getPropLen(a));
          break;
        case 5: { // inc
          const val = toInt16(this.readVar(a, true)) + 1;
          this.writeVar(a, val, true);
          break;
        }
        case 6: { // dec
          const val = toInt16(this.readVar(a, true)) - 1;
          this.writeVar(a, val, true);
          break;
        }
        case 7: // print_addr
          this.printText(this.decodeZString(a).text);
          break;
        case 8: // call_1s
          this.doCall(a, [], true);
          break;
        case 9: // remove_obj
          this.removeObj(a);
          break;
        case 10: // print_obj
          this.printText(this.getObjectName(a));
          break;
        case 11: // ret
          this.doReturn(a);
          break;
        case 12: // jump
          this.pc = this.pc + toInt16(a) - 2;
          break;
        case 13: // print_paddr
          this.printText(this.decodeZString(this.unpackAddr(a)).text);
          break;
        case 14: // load
          this.storeResult(this.readVar(a, true));
          break;
        case 15: // not (v1-4) / call_1n (v5+)
          if (this.version <= 4) this.storeResult(~a & 0xffff);
          else this.doCall(a, [], false);
          break;
        default:
          throw new Error(`Unknown 1OP opcode ${code} at PC 0x${this.pc.toString(16)}`);
      }
    }

    /* ---------- 0OP Opcodes ---------- */
    exec0OP(code) {
      switch (code) {
        case 0: // rtrue
          this.doReturn(1);
          break;
        case 1: // rfalse
          this.doReturn(0);
          break;
        case 2: { // print
          const res = this.decodeZString(this.pc);
          this.pc = res.nextAddr;
          this.printText(res.text);
          break;
        }
        case 3: { // print_ret
          const res = this.decodeZString(this.pc);
          this.pc = res.nextAddr;
          this.printText(res.text + '\n');
          this.doReturn(1);
          break;
        }
        case 4: // nop
          break;
        case 5: { // save (v1-4)
          let ok = false;
          if (this.cb.onSave) {
            // Save PC positioned at the branch offset so restore can branch true!
            ok = Boolean(this.cb.onSave(this.createSnapshot('v3_save')));
          }
          this.branch(ok);
          break;
        }
        case 6: { // restore (v1-4)
          let ok = false;
          let isPromptSnap = false;
          if (this.cb.onRestore) {
            const snap = this.cb.onRestore();
            if (snap) {
              isPromptSnap = snap.savePoint === 'prompt' || Boolean(snap.waitingFor);
              ok = this.restoreSnapshot(snap);
            }
          }
          if (ok && isPromptSnap) {
            this.printText('Restored.\n');
            this.flushOutput();
            if (this.cb.onStatusUpdate) this.cb.onStatusUpdate(this.getLiveGameInfo());
            break;
          }
          // After restoring an in-game save snapshot (whose PC points at save's branch offset), branch true!
          this.branch(ok);
          break;
        }
        case 7: // restart
          this.flushOutput();
          this.initFromOriginal();
          if (this.cb.onRestart) this.cb.onRestart();
          break;
        case 8: // ret_popped
          this.doReturn(this.popStack());
          break;
        case 9: // pop (v1-4) / catch (v5+)
          if (this.version <= 4) this.popStack();
          else this.storeResult(this.callStack.length);
          break;
        case 10: // quit
          this.flushOutput();
          this.halted = true;
          this.running = false;
          if (this.cb.onQuit) this.cb.onQuit();
          break;
        case 11: // new_line
          this.printText('\n');
          break;
        case 12: // show_status (v3)
          if (this.cb.onStatusUpdate) this.cb.onStatusUpdate(this.getLiveGameInfo());
          break;
        case 13: // verify
          this.branch(this.verifyChecksum());
          break;
        case 15: // piracy (v5+)
          this.branch(true);
          break;
        default:
          throw new Error(`Unknown 0OP opcode ${code} at PC 0x${this.pc.toString(16)}`);
      }
    }

    /* ---------- VAR Opcodes ---------- */
    execVAR(code, ops) {
      switch (code) {
        case 0: // call / call_vs
          this.doCall(ops[0], ops.slice(1), true);
          break;
        case 1: // storew
          this.writeU16(toUint16(ops[0] + 2 * toInt16(ops[1])), ops[2]);
          break;
        case 2: // storeb
          this.writeU8(toUint16(ops[0] + toInt16(ops[1])), ops[2]);
          break;
        case 3: // put_prop
          this.putProp(ops[0], ops[1], ops[2]);
          break;
        case 4: { // sread (v1-4) / aread (v5+)
          this.flushOutput();
          if (this.cb.onStatusUpdate) this.cb.onStatusUpdate(this.getLiveGameInfo());
          const storeVar = this.version >= 5 ? this.fetchByte() : null;
          this.waitingFor = {
            kind: 'read',
            textAddr: ops[0],
            parseAddr: ops[1] || 0,
            storeVar
          };
          break;
        }
        case 5: // print_char
          this.printText(this.zsciiToChar(ops[0]));
          break;
        case 6: // print_num
          this.printText(String(toInt16(ops[0])));
          break;
        case 7: // random
          this.storeResult(this.random(toInt16(ops[0])));
          break;
        case 8: // push
          this.pushStack(ops[0]);
          break;
        case 9: { // pull
          const val = this.popStack();
          this.writeVar(ops[0], val, true);
          break;
        }
        case 10: // split_window
          this.upperHeight = ops[0] || 0;
          if (this.upperHeight === 0) {
            this.upperLines = [];
          } else {
            this.upperLines = this.upperLines.slice(0, this.upperHeight);
            while (this.upperLines.length < this.upperHeight) this.upperLines.push('');
          }
          break;
        case 11: // set_window
          this.currentWindow = ops[0] || 0;
          if (this.currentWindow === 1) {
            this.cursorRow = 1;
            this.cursorCol = 1;
          }
          break;
        case 12: // call_vs2
          this.doCall(ops[0], ops.slice(1), true);
          break;
        case 13: { // erase_window
          const w = toInt16(ops[0]);
          if (w === 1 || w === -1 || w === -2) {
            this.upperLines = Array(this.upperHeight).fill('');
            this.cursorRow = 1;
            this.cursorCol = 1;
          }
          if (w === -1) this.upperHeight = 0;
          break;
        }
        case 14: // erase_line
          break;
        case 15: // set_cursor
          this.cursorRow = ops[0] || 1;
          this.cursorCol = ops[1] || 1;
          break;
        case 16: // get_cursor
          this.writeU16(ops[0], this.cursorRow);
          this.writeU16(ops[0] + 2, this.cursorCol);
          break;
        case 17: // set_text_style
          this.textStyle = ops[0] || 0;
          break;
        case 18: // buffer_mode
          break;
        case 19: { // output_stream
          const s = toInt16(ops[0]);
          if (s === 1) this.outputStream1 = true;
          else if (s === -1) this.outputStream1 = false;
          else if (s === 3) {
            this.stream3Stack.push({ tableAddr: ops[1], count: 0 });
          } else if (s === -3 && this.stream3Stack.length > 0) {
            const top = this.stream3Stack.pop();
            this.writeU16(top.tableAddr, top.count);
          }
          break;
        }
        case 20: // input_stream
          break;
        case 21: // sound_effect
          break;
        case 22: { // read_char (v4+)
          this.flushOutput();
          if (this.cb.onStatusUpdate) this.cb.onStatusUpdate(this.getLiveGameInfo());
          const storeVar = this.fetchByte();
          this.waitingFor = { kind: 'read_char', storeVar };
          break;
        }
        case 23: { // scan_table
          const x = ops[0];
          const table = ops[1];
          const len = ops[2];
          const form = ops.length >= 4 ? ops[3] : 0x82;
          const isWord = (form & 0x80) !== 0;
          const step = form & 0x7f;
          let found = 0;
          for (let i = 0; i < len; i++) {
            const addr = table + i * step;
            const v = isWord ? this.readU16(addr) : this.readU8(addr);
            if (v === x) {
              found = addr;
              break;
            }
          }
          this.storeResult(found);
          this.branch(found !== 0);
          break;
        }
        case 24: // not (v5+)
          this.storeResult(~ops[0] & 0xffff);
          break;
        case 25: // call_vn
        case 26: // call_vn2
          this.doCall(ops[0], ops.slice(1), false);
          break;
        case 27: // tokenise
          this.tokenise(ops[0], ops[1], ops[2] || this.dictAddr, Boolean(ops[3]));
          break;
        case 28: { // encode_text
          const src = ops[0] + ops[2];
          let str = '';
          for (let i = 0; i < ops[1]; i++) str += String.fromCharCode(this.readU8(src + i));
          const enc = this.encodeDictWord(str.toLowerCase());
          for (let i = 0; i < enc.length; i++) this.writeU8(ops[3] + i, enc[i]);
          break;
        }
        case 29: { // copy_table
          const first = ops[0];
          const second = ops[1];
          const size = toInt16(ops[2]);
          if (second === 0) {
            const n = Math.abs(size);
            for (let i = 0; i < n; i++) this.writeU8(first + i, 0);
          } else if (size < 0 || first > second) {
            const n = Math.abs(size);
            for (let i = 0; i < n; i++) this.writeU8(second + i, this.readU8(first + i));
          } else {
            for (let i = size - 1; i >= 0; i--) this.writeU8(second + i, this.readU8(first + i));
          }
          break;
        }
        case 30: { // print_table
          const addr = ops[0];
          const width = ops[1];
          const height = ops.length >= 3 ? ops[2] : 1;
          const skip = ops.length >= 4 ? ops[3] : 0;
          let p = addr;
          for (let r = 0; r < height; r++) {
            if (r > 0) this.printText('\n');
            for (let c = 0; c < width; c++) {
              this.printText(this.zsciiToChar(this.readU8(p++)));
            }
            p += skip;
          }
          break;
        }
        case 31: // check_arg_count
          this.branch(ops[0] <= this.frame().argCount);
          break;
        default:
          throw new Error(`Unknown VAR opcode ${code} at PC 0x${this.pc.toString(16)}`);
      }
    }

    /* ---------- EXT Opcodes (v5+) ---------- */
    execEXT(code, ops) {
      switch (code) {
        case 0: { // save (v5+)
          const storeVar = this.fetchByte();
          let ok = false;
          if (this.cb.onSave) {
            // Snapshot right before storing; on restore we write 2 to storeVar
            const snap = this.createSnapshot('v5_save');
            snap.extSaveStoreVar = storeVar;
            ok = Boolean(this.cb.onSave(snap));
          }
          this.writeVar(storeVar, ok ? 1 : 0);
          break;
        }
        case 1: { // restore (v5+)
          const storeVar = this.fetchByte();
          if (this.cb.onRestore) {
            const snap = this.cb.onRestore();
            if (snap) {
              const isPromptSnap = snap.savePoint === 'prompt' || Boolean(snap.waitingFor);
              if (this.restoreSnapshot(snap)) {
                if (isPromptSnap) {
                  this.printText('Restored.\n');
                  this.flushOutput();
                  if (this.cb.onStatusUpdate) this.cb.onStatusUpdate(this.getLiveGameInfo());
                } else {
                  this.writeVar(snap.extSaveStoreVar ?? storeVar, 2);
                }
                return;
              }
            }
          }
          this.writeVar(storeVar, 0);
          break;
        }
        case 2: { // log_shift
          const num = ops[0];
          const places = toInt16(ops[1]);
          this.storeResult(places >= 0 ? (num << places) & 0xffff : (num >>> -places) & 0xffff);
          break;
        }
        case 3: { // art_shift
          const num = toInt16(ops[0]);
          const places = toInt16(ops[1]);
          this.storeResult(places >= 0 ? (num << places) & 0xffff : (num >> -places) & 0xffff);
          break;
        }
        case 4: // set_font
          this.storeResult(1);
          break;
        case 9: { // save_undo
          const storeVar = this.fetchByte();
          const snap = this.createSnapshot();
          snap.undoStoreVar = storeVar;
          this.undoStack.push(snap);
          if (this.undoStack.length > 20) this.undoStack.shift();
          this.writeVar(storeVar, 1);
          break;
        }
        case 10: { // restore_undo
          const storeVar = this.fetchByte();
          if (this.undoStack.length > 0) {
            const snap = this.undoStack.pop();
            if (this.restoreSnapshot(snap)) {
              this.writeVar(snap.undoStoreVar ?? storeVar, 2);
              return;
            }
          }
          this.writeVar(storeVar, 0);
          break;
        }
        case 11: // print_unicode
          this.printText(String.fromCharCode(ops[0]));
          break;
        case 12: // check_unicode
          this.storeResult(3);
          break;
        default:
          // Gracefully ignore obscure v6 graphical extended opcodes
          break;
      }
    }
  }

  globalScope.ZMachine = ZMachine;
  globalScope.extractStoryBytes = extractStoryBytes;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ZMachine, extractStoryBytes };
  }
})(typeof window !== 'undefined' ? window : globalThis);
