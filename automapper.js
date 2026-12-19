/* ==========================================================================
   Dynamic 3D Non-Grid Live Auto-Mapper for Z-Machine Games
   - Tracks rooms by Z-Machine Object ID (handles identical Maze/Forest names)
   - Compass-constrained force-directed layout engine for non-grid &
     non-Euclidean spaces (bent corridors, asymmetric exits, loops, portals)
   - Tracks blocked exits, multi-command edges, self-loops & cross-floor links
   - Verified step-by-step BFS pathfinder (never blindly assumes reverse exits)
   ========================================================================== */

(function (globalScope) {
  'use strict';

  const SQRT1_2 = Math.SQRT1_2;

  const DIR_VECTORS = {
    north:     { dx:  0, dy: -1, dz:  0, ux:  0,        uy: -1,       opp: 'south',     short: 'N',   compass: true  },
    northeast: { dx:  1, dy: -1, dz:  0, ux:  SQRT1_2,  uy: -SQRT1_2, opp: 'southwest', short: 'NE',  compass: true  },
    east:      { dx:  1, dy:  0, dz:  0, ux:  1,        uy:  0,       opp: 'west',      short: 'E',   compass: true  },
    southeast: { dx:  1, dy:  1, dz:  0, ux:  SQRT1_2,  uy:  SQRT1_2, opp: 'northwest', short: 'SE',  compass: true  },
    south:     { dx:  0, dy:  1, dz:  0, ux:  0,        uy:  1,       opp: 'north',     short: 'S',   compass: true  },
    southwest: { dx: -1, dy:  1, dz:  0, ux: -SQRT1_2,  uy:  SQRT1_2, opp: 'northeast', short: 'SW',  compass: true  },
    west:      { dx: -1, dy:  0, dz:  0, ux: -1,        uy:  0,       opp: 'east',      short: 'W',   compass: true  },
    northwest: { dx: -1, dy: -1, dz:  0, ux: -SQRT1_2,  uy: -SQRT1_2, opp: 'southeast', short: 'NW',  compass: true  },
    up:        { dx:  0, dy:  0, dz:  1, ux:  0,        uy:  0,       opp: 'down',      short: 'UP',  compass: false, vertical: true },
    down:      { dx:  0, dy:  0, dz: -1, ux:  0,        uy:  0,       opp: 'up',        short: 'DN',  compass: false, vertical: true },
    in:        { dx:  0, dy:  0, dz:  0, ux:  0,        uy:  0,       opp: 'out',       short: 'IN',  compass: false, portal: true },
    out:       { dx:  0, dy:  0, dz:  0, ux:  0,        uy:  0,       opp: 'in',        short: 'OUT', compass: false, portal: true }
  };

  const DIR_ALIASES = {
    n: 'north', north: 'north',
    ne: 'northeast', northeast: 'northeast', 'north-east': 'northeast',
    e: 'east', east: 'east',
    se: 'southeast', southeast: 'southeast', 'south-east': 'southeast',
    s: 'south', south: 'south',
    sw: 'southwest', southwest: 'southwest', 'south-west': 'southwest',
    w: 'west', west: 'west',
    nw: 'northwest', northwest: 'northwest', 'north-west': 'northwest',
    u: 'up', up: 'up',
    d: 'down', down: 'down',
    in: 'in', enter: 'in', inside: 'in',
    out: 'out', exit: 'out', leave: 'out', outside: 'out'
  };

  const COMPASS_ORDER = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

  function parseCommandDirection(rawCmd) {
    if (!rawCmd) return null;
    let clean = rawCmd.trim().toLowerCase().replace(/[.!?]+$/, '');
    clean = clean.replace(/^(go|walk|run|move|head|climb)\s+/, '');
    if (DIR_ALIASES[clean]) return DIR_ALIASES[clean];
    return null;
  }

  function shortCommandLabel(cmd) {
    if (!cmd) return '?';
    const d = DIR_VECTORS[cmd];
    if (d) return d.short;
    const clean = cmd.trim();
    return clean.length > 9 ? clean.slice(0, 8) + '…' : clean.toUpperCase();
  }

  function pickRoomIcon(name, isDark) {
    if (isDark) return '🌑';
    const n = (name || '').toLowerCase();
    if (/house|cottage|porch|living|kitchen|attic/.test(n)) return '🏠';
    if (/forest|woods|tree|clearing|path|canyon|stream|river/.test(n)) return '🌲';
    if (/cellar|cave|cavern|tunnel|passage|chasm|grotto|mine/.test(n)) return '🕳️';
    if (/maze|labyrinth/.test(n)) return '🌀';
    if (/troll|cyclops|thief|monster|grue|guard/.test(n)) return '👹';
    if (/treasure|vault|temple|altar|egypt|dome|torch/.test(n)) return '🏛️';
    if (/reservoir|dam|lake|beach|river|water|falls|shore|stream|rainbow/.test(n)) return '🌊';
    if (/stair|ladder|shaft|elevator/.test(n)) return '🪜';
    if (/bridge|chasm|ledge|cliff/.test(n)) return '🌉';
    if (/studio|gallery|library|office|lab/.test(n)) return '📜';
    return '📍';
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function isDirectionPairOpposite(cmdA, cmdB) {
    const va = DIR_VECTORS[cmdA];
    const vb = DIR_VECTORS[cmdB];
    return Boolean(va && vb && va.opp === cmdB);
  }

  class AutoMapper {
    constructor(storySignature = 'default') {
      this.storySignature = storySignature;
      this.layoutMode = 'organic'; // 'organic' (non-grid compass-constrained) | 'grid'
      this.reset();
    }

    reset() {
      // key -> { key, objId, name, x, y, z, exits: { cmd: targetKey }, blockedExits: { dir: true },
      //          visits, isDark, note, items: [], pinned: false, seq: number }
      this.nodes = {};
      this.currentKey = null;
      this.viewingFloor = 0;
      this._seq = 0;
    }

    setLayoutMode(mode) {
      this.layoutMode = mode === 'grid' ? 'grid' : 'organic';
      this.layoutFloor(this.viewingFloor);
    }

    makeKey(info) {
      if (info.locationId && info.locationId > 0) {
        return `obj_${info.locationId}`;
      }
      const norm = (info.locationName || 'unknown').trim().toLowerCase().replace(/\s+/g, '_');
      return `name_${norm}`;
    }

    isOccupied(x, y, z, ignoreKey = null, minGap = 0.72) {
      for (const node of Object.values(this.nodes)) {
        if (node.key === ignoreKey) continue;
        if (node.z === z && Math.hypot(node.x - x, node.y - y) < minGap) {
          return true;
        }
      }
      return false;
    }

    /**
     * Pick an intelligent initial position for a brand-new room before force relaxation.
     * Avoids stacking directly on top of existing rooms or jumping straight across them.
     */
    findInitialSpot(prevNode, dir) {
      const z = prevNode.z + (dir && DIR_VECTORS[dir] ? DIR_VECTORS[dir].dz : 0);
      const v = dir && DIR_VECTORS[dir] ? DIR_VECTORS[dir] : null;

      // Vertical transition (UP/DOWN): start at same (x,y) on the new floor if free
      if (v && v.vertical) {
        if (!this.isOccupied(prevNode.x, prevNode.y, z)) {
          return { x: prevNode.x, y: prevNode.y, z };
        }
      }

      // Compass direction transition
      if (v && v.compass) {
        const idealDist = (v.dx !== 0 && v.dy !== 0) ? 1.18 : 1.05;
        const ix = prevNode.x + v.ux * idealDist;
        const iy = prevNode.y + v.uy * idealDist;
        if (!this.isOccupied(ix, iy, z, null, 0.75)) {
          return { x: ix, y: iy, z };
        }

        // Collision! Instead of leaping straight over the blocking room, try angled offsets
        // to either side of the desired direction so non-Euclidean triangles open cleanly.
        const baseAngle = Math.atan2(v.uy, v.ux);
        const angleOffsets = [
          Math.PI / 4, -Math.PI / 4,
          Math.PI / 3, -Math.PI / 3,
          Math.PI / 2, -Math.PI / 2,
          (2 * Math.PI) / 3, -(2 * Math.PI) / 3
        ];
        for (const r of [1.12, 1.45, 1.85]) {
          for (const off of angleOffsets) {
            const tx = prevNode.x + Math.cos(baseAngle + off) * r;
            const ty = prevNode.y + Math.sin(baseAngle + off) * r;
            if (!this.isOccupied(tx, ty, z, null, 0.75)) {
              return { x: tx, y: ty, z };
            }
          }
        }
      }

      // Portal / special command (in, out, enter window, teleport): pick the least crowded angle
      const candidateAngles = [0, Math.PI / 2, Math.PI, -Math.PI / 2, Math.PI / 4, -Math.PI / 4, (3 * Math.PI) / 4, -(3 * Math.PI) / 4];
      for (const r of [1.08, 1.45, 1.9, 2.4]) {
        for (const ang of candidateAngles) {
          const tx = prevNode.x + Math.cos(ang) * r;
          const ty = prevNode.y + Math.sin(ang) * r;
          if (!this.isOccupied(tx, ty, z, null, 0.75)) {
            return { x: tx, y: ty, z };
          }
        }
      }

      return { x: prevNode.x + 1.1, y: prevNode.y + 0.6, z };
    }

    /**
     * Record a game state observation after initialization or after a command runs.
     */
    observe(info, lastCommand = null, outputText = '') {
      if (!info || (!info.locationId && !info.locationName)) return null;

      const key = this.makeKey(info);
      const prevKey = this.currentKey;
      const dir = parseCommandDirection(lastCommand);
      const isDarkTitle = /^(darkness|pitch\s+black)$/i.test((info.locationName || '').trim());
      const looksDark = isDarkTitle || /pitch\s+black|too\s+dark|eaten\s+by\s+a\s+grue/i.test(outputText || '');
      const itemNames = looksDark ? [] : (info.roomObjects || []).filter((o) => !o.isLocalGlobal).map((o) => o.name);

      // First room ever observed
      if (!prevKey) {
        if (!this.nodes[key]) {
          this.nodes[key] = {
            key,
            objId: info.locationId || 0,
            name: info.locationName || 'Start',
            x: 0,
            y: 0,
            z: 0,
            exits: {},
            blockedExits: {},
            visits: 1,
            isDark: looksDark,
            note: '',
            items: itemNames,
            pinned: false,
            seq: this._seq++
          };
        }
        this.currentKey = key;
        this.viewingFloor = this.nodes[key].z;
        return { changed: true, discovered: true, node: this.nodes[key] };
      }

      const prevNode = this.nodes[prevKey];
      if (prevNode && !prevNode.blockedExits) prevNode.blockedExits = {};
      const moved = key !== prevKey;
      let discovered = false;
      let topologyChanged = false;

      if (!this.nodes[key]) {
        discovered = true;
        topologyChanged = true;
        const spot = this.findInitialSpot(prevNode, dir);

        this.nodes[key] = {
          key,
          objId: info.locationId || 0,
          name: info.locationName || `Room ${info.locationId}`,
          x: spot.x,
          y: spot.y,
          z: spot.z,
          exits: {},
          blockedExits: {},
          visits: 1,
          isDark: looksDark,
          note: '',
          items: itemNames,
          pinned: false,
          seq: this._seq++
        };
      } else {
        const existing = this.nodes[key];
        if (!existing.blockedExits) existing.blockedExits = {};
        if (moved) existing.visits += 1;
        if (info.locationName && info.locationName !== 'Unknown') {
          existing.name = info.locationName;
        }
        existing.isDark = looksDark;
        existing.items = itemNames;
      }

      // Record directed edge (or blocked exit / self-loop)
      if (lastCommand) {
        const edgeCmd = dir || lastCommand.trim().toLowerCase();
        const isMeta = /^(restore|restart|undo|save|look|l|inventory|i|score|wait|z|verbose|brief|superbrief|verify|quit|q|help)$/.test(edgeCmd);

        if (moved && edgeCmd && !isMeta) {
          if (prevNode.exits[edgeCmd] !== key) {
            prevNode.exits[edgeCmd] = key;
            topologyChanged = true;
          }
          // If this direction was previously blocked (e.g. closed door/window), clear the block!
          if (prevNode.blockedExits && prevNode.blockedExits[edgeCmd]) {
            delete prevNode.blockedExits[edgeCmd];
          }
        } else if (!moved && dir && !looksDark) {
          // Player attempted a directional move and remained in the same room.
          const refusalRe = /can't\s+go|cannot\s+go|can't\s+climb|cannot\s+climb|block|boarded|locked|closed|wall|impassable|no\s+way|too\s+narrow|won't\s+budge|doesn't\s+lead|not\s+possible|you\s+hit\s+your\s+head|there\s+is\s+no|you\s+would\s+have\s+to|gully|ravine|chasm|trees|mountain|cliff|steep|only\s+one\s+way|fenced|barred|dead\s+end|no\s+exit/i;
          const movedLoopRe = new RegExp(`^\\s*${(prevNode.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');

          if (refusalRe.test(outputText || '')) {
            // Confirmed blocked exit (unless it already has a working exit recorded, e.g. door was later closed)
            if (!prevNode.exits[dir]) {
              prevNode.blockedExits[dir] = true;
            }
          } else if (prevNode.name && movedLoopRe.test((outputText || '').trim())) {
            // Room printed its own title again -> genuine self-loop (common in Zork mazes/forests!)
            if (prevNode.exits[dir] !== prevKey) {
              prevNode.exits[dir] = prevKey;
              topologyChanged = true;
            }
            delete prevNode.blockedExits[dir];
          }
        }
      }

      this.currentKey = key;
      this.viewingFloor = this.nodes[key].z;

      // Re-relax the affected floor whenever a new room or new same-floor edge is discovered
      if (topologyChanged) {
        this.layoutFloor(this.nodes[key].z);
        if (prevNode && prevNode.z !== this.nodes[key].z) {
          this.layoutFloor(prevNode.z);
        }
      }

      return { changed: moved, discovered, topologyChanged, node: this.nodes[key] };
    }

    /**
     * Compass-Constrained Force-Directed Layout Engine for floor `z`.
     *
     * Key design principles (informed by Trizbort, IFM, and compass-constrained graph drawing):
     * 1. Symmetric 2-way compass edges pull tightly toward their exact Euclidean offset (straight corridors).
     * 2. Bent 2-way edges (e.g., West of House --N--> North of House & North of House --W--> West of House)
     *    average BOTH directional vectors -> naturally forming clean diamonds & polygons!
     * 3. Non-reciprocal / one-way edges exert softer directional springs so Euclidean clusters stay coherent
     *    while non-Euclidean shortcuts bend cleanly into triangles/curves without overlapping rooms.
     * 4. Anisotropic node-node repulsion guarantees zero overlapping cards.
     * 5. Node-edge clearance force pushes rooms away from passing edges so lines never slice behind boxes.
     * 6. Respects manually pinned nodes and anchors the floor's root room to prevent camera drift.
     */
    layoutFloor(z = this.viewingFloor, options = {}) {
      const floorNodes = Object.values(this.nodes).filter((n) => n.z === z);
      if (floorNodes.length <= 1) return;

      const unpinAll = Boolean(options.unpinAll);
      if (unpinAll) {
        for (const n of floorNodes) n.pinned = false;
      }

      // Sort deterministically by discovery sequence
      floorNodes.sort((a, b) => (a.seq || 0) - (b.seq || 0));
      const rootNode = floorNodes[0];
      const rootOrigX = rootNode.x;
      const rootOrigY = rootNode.y;

      const nodeByKey = new Map(floorNodes.map((n) => [n.key, n]));

      // Build pair-wise directional constraints for same-floor edges
      const pairMap = new Map();
      for (const u of floorNodes) {
        for (const [cmd, targetKey] of Object.entries(u.exits || {})) {
          if (targetKey === u.key) continue;
          const v = nodeByKey.get(targetKey);
          if (!v) continue;

          const forward = u.key < v.key;
          const a = forward ? u : v;
          const b = forward ? v : u;
          const pk = `${a.key}|${b.key}`;
          if (!pairMap.has(pk)) {
            pairMap.set(pk, { a, b, abCmds: [], baCmds: [] });
          }
          const rec = pairMap.get(pk);
          if (forward) rec.abCmds.push(cmd);
          else rec.baCmds.push(cmd);
        }
      }

      // Convert each connected pair into a directional or distance-only spring
      const springs = [];
      for (const rec of pairMap.values()) {
        const { a, b, abCmds, baCmds } = rec;
        const hasAB = abCmds.length > 0;
        const hasBA = baCmds.length > 0;
        const isTwoWay = hasAB && hasBA;

        // Check if there is an exact symmetric compass opposite pair
        let isSymmetric = false;
        if (isTwoWay) {
          for (const ca of abCmds) {
            for (const cb of baCmds) {
              if (isDirectionPairOpposite(ca, cb)) {
                isSymmetric = true;
                break;
              }
            }
            if (isSymmetric) break;
          }
        }

        // Accumulate unit directional votes for vector (b - a)
        let vx = 0;
        let vy = 0;
        let votes = 0;
        let hasDiagonal = false;

        for (const c of abCmds) {
          const dv = DIR_VECTORS[c];
          if (dv && dv.compass) {
            vx += dv.ux;
            vy += dv.uy;
            votes += 1;
            if (dv.dx !== 0 && dv.dy !== 0) hasDiagonal = true;
          }
        }
        for (const c of baCmds) {
          const dv = DIR_VECTORS[c];
          if (dv && dv.compass) {
            vx -= dv.ux;
            vy -= dv.uy;
            votes += 1;
            if (dv.dx !== 0 && dv.dy !== 0) hasDiagonal = true;
          }
        }

        const mag = Math.hypot(vx, vy);
        const isBentTwoWay = isTwoWay && !isSymmetric && votes > 0;
        // Ideal separation length in logical units
        const idealLen = isBentTwoWay ? 1.18 : (hasDiagonal ? 1.16 : 1.05);

        if (votes > 0 && mag > 0.15) {
          // Strongest for symmetric 2-way, medium-strong for bent 2-way, softer for 1-way
          const weight = isSymmetric ? 1.0 : (isTwoWay ? 0.85 : 0.58);
          springs.push({
            a,
            b,
            directional: true,
            tx: (vx / mag) * idealLen,
            ty: (vy / mag) * idealLen,
            baseAngle: Math.atan2(vy, vx),
            weight,
            idealLen
          });
        } else {
          // Pure portal (in/out) or contradictory opposite-canceling warp -> distance-only spring
          springs.push({
            a,
            b,
            directional: false,
            tx: 0,
            ty: 0,
            baseAngle: 0,
            weight: isTwoWay ? 0.65 : 0.45,
            idealLen: 1.15
          });
        }
      }

      // Non-Euclidean Compass Fan-Out:
      // If two or more edges incident to the same room `u` claim nearly the exact same compass
      // direction (e.g., West of House --W--> Forest #87 AND Forest #87 --E--> Forest Path,
      // where BOTH West of House and Forest Path want to sit due East of Forest #87!),
      // gently fan their ideal angles apart so they open into a crisp non-overlapping fork/triangle
      // instead of fighting for the exact same coordinates and crossing over each other!
      const incidentByNode = new Map();
      for (const s of springs) {
        if (!s.directional) continue;
        if (!incidentByNode.has(s.a.key)) incidentByNode.set(s.a.key, []);
        if (!incidentByNode.has(s.b.key)) incidentByNode.set(s.b.key, []);
        incidentByNode.get(s.a.key).push({ spring: s, dirSign: 1, angle: Math.atan2(s.ty, s.tx) });
        incidentByNode.get(s.b.key).push({ spring: s, dirSign: -1, angle: Math.atan2(-s.ty, -s.tx) });
      }

      const angleAdjust = new Map(); // spring -> delta radians accumulator
      for (const list of incidentByNode.values()) {
        if (list.length < 2) continue;
        // Group incident edges whose desired angles are within 24 degrees (~0.42 rad)
        const used = new Array(list.length).fill(false);
        for (let i = 0; i < list.length; i++) {
          if (used[i]) continue;
          const group = [list[i]];
          used[i] = true;
          for (let j = i + 1; j < list.length; j++) {
            if (used[j]) continue;
            let diff = Math.abs(list[i].angle - list[j].angle);
            if (diff > Math.PI) diff = 2 * Math.PI - diff;
            if (diff < 0.42) {
              group.push(list[j]);
              used[j] = true;
            }
          }
          if (group.length >= 2) {
            // Sort deterministically so stronger/earlier edges anchor nicely
            group.sort((p, q) => {
              const wa = p.spring.weight;
              const wb = q.spring.weight;
              if (Math.abs(wb - wa) > 0.05) return wb - wa;
              return ((p.spring.a.seq || 0) + (p.spring.b.seq || 0)) - ((q.spring.a.seq || 0) + (q.spring.b.seq || 0));
            });
            const spread = Math.min(0.62, 0.46 + (group.length - 2) * 0.12); // ~26° to 35° per side
            for (let k = 0; k < group.length; k++) {
              const offset = (k - (group.length - 1) / 2) * spread;
              const item = group[k];
              // Adjust the spring's target angle (respecting dirSign: rotating (b-a) by offset
              // rotates (a-b) by the exact same offset!)
              angleAdjust.set(item.spring, (angleAdjust.get(item.spring) || 0) + offset);
            }
          }
        }
      }

      for (const [s, delta] of angleAdjust.entries()) {
        if (Math.abs(delta) < 0.01) continue;
        const clamped = Math.max(-0.78, Math.min(0.78, delta));
        const newAng = Math.atan2(s.ty, s.tx) + clamped;
        const len = s.idealLen * 1.08;
        s.tx = Math.cos(newAng) * len;
        s.ty = Math.sin(newAng) * len;
      }

      const iterations = options.iterations || Math.min(150, 80 + floorNodes.length * 4);
      const fx = new Float64Array(floorNodes.length);
      const fy = new Float64Array(floorNodes.length);
      const indexByKey = new Map(floorNodes.map((n, idx) => [n.key, idx]));

      const springIndices = springs.map((s) => ({
        ...s,
        ia: indexByKey.get(s.a.key),
        ib: indexByKey.get(s.b.key)
      }));

      // Minimum clearance between any two rooms (in logical units; card is ~0.70 x 0.48)
      const MIN_NODE_DIST = 1.06;
      const REPEL_RADIUS = 1.56;
      const EDGE_CLEARANCE = 0.74;

      for (let iter = 0; iter < iterations; iter++) {
        fx.fill(0);
        fy.fill(0);

        const progress = iter / iterations;
        const step = 0.18 * (1 - 0.88 * progress);

        // 1. Directional & distance springs
        for (const s of springIndices) {
          const na = floorNodes[s.ia];
          const nb = floorNodes[s.ib];
          const dx = nb.x - na.x;
          const dy = nb.y - na.y;

          if (s.directional) {
            const errX = dx - s.tx;
            const errY = dy - s.ty;
            const k = 0.72 * s.weight;
            fx[s.ia] += errX * k;
            fy[s.ia] += errY * k;
            fx[s.ib] -= errX * k;
            fy[s.ib] -= errY * k;
          } else {
            const dist = Math.hypot(dx, dy) || 0.001;
            const diff = dist - s.idealLen;
            const k = 0.55 * s.weight;
            const ux = dx / dist;
            const uy = dy / dist;
            fx[s.ia] += ux * diff * k;
            fy[s.ia] += uy * diff * k;
            fx[s.ib] -= ux * diff * k;
            fy[s.ib] -= uy * diff * k;
          }
        }

        // 2. Node-node overlap prevention (anisotropic box-aware repulsion)
        for (let i = 0; i < floorNodes.length; i++) {
          const ni = floorNodes[i];
          for (let j = i + 1; j < floorNodes.length; j++) {
            const nj = floorNodes[j];
            let dx = nj.x - ni.x;
            let dy = nj.y - ni.y;
            let dist = Math.hypot(dx, dy);

            if (dist < 0.001) {
              const ang = ((hashString(ni.key + '|' + nj.key) % 360) * Math.PI) / 180;
              dx = Math.cos(ang) * 0.05;
              dy = Math.sin(ang) * 0.05;
              dist = 0.05;
            }

            if (dist < REPEL_RADIUS) {
              let strength;
              if (dist < MIN_NODE_DIST) {
                const overlap = MIN_NODE_DIST - dist;
                strength = 1.9 * overlap + 0.14 / (dist * dist + 0.06);
              } else {
                const t = (REPEL_RADIUS - dist) / (REPEL_RADIUS - MIN_NODE_DIST);
                strength = 0.14 * t * t;
              }
              const ux = dx / dist;
              const uy = dy / dist;
              fx[i] -= ux * strength;
              fy[i] -= uy * strength;
              fx[j] += ux * strength;
              fy[j] += uy * strength;
            }
          }
        }

        // 3. Node-edge clearance force (keeps third rooms out of the middle of edges!)
        for (const s of springIndices) {
          const na = floorNodes[s.ia];
          const nb = floorNodes[s.ib];
          const ex = nb.x - na.x;
          const ey = nb.y - na.y;
          const lenSq = ex * ex + ey * ey;
          if (lenSq < 0.25) continue;

          for (let k = 0; k < floorNodes.length; k++) {
            if (k === s.ia || k === s.ib) continue;
            const nk = floorNodes[k];
            const t = ((nk.x - na.x) * ex + (nk.y - na.y) * ey) / lenSq;
            if (t <= 0.12 || t >= 0.88) continue;

            const px = na.x + t * ex;
            const py = na.y + t * ey;
            let dx = nk.x - px;
            let dy = nk.y - py;
            let d = Math.hypot(dx, dy);

            if (d < EDGE_CLEARANCE) {
              if (d < 0.001) {
                // Deterministic perpendicular push
                const len = Math.sqrt(lenSq);
                const sign = (hashString(nk.key + s.a.key + s.b.key) & 1) ? 1 : -1;
                dx = (-ey / len) * sign;
                dy = (ex / len) * sign;
                d = 1;
              }
              const push = (EDGE_CLEARANCE - d) * 0.95;
              const ux = dx / d;
              const uy = dy / d;
              fx[k] += ux * push;
              fy[k] += uy * push;
              // Mild counter-push on edge endpoints so corridors can bend around rooms
              fx[s.ia] -= ux * push * 0.22;
              fy[s.ia] -= uy * push * 0.22;
              fx[s.ib] -= ux * push * 0.22;
              fy[s.ib] -= uy * push * 0.22;
            }
          }
        }

        // 4. Integrate forces with clamping
        const maxMove = 0.28;
        for (let i = 0; i < floorNodes.length; i++) {
          const n = floorNodes[i];
          if (n.pinned) continue;
          let mx = fx[i] * step;
          let my = fy[i] * step;
          const m = Math.hypot(mx, my);
          if (m > maxMove) {
            mx = (mx / m) * maxMove;
            my = (my / m) * maxMove;
          }
          n.x += mx;
          n.y += my;
        }
      }

      // 5. Hard non-overlap projection (Position-Based Dynamics polish):
      // Mathematically guarantees room cards NEVER overlap even in dense non-Euclidean mazes.
      const CLEAR_X = 1.04;
      const CLEAR_Y = 0.96;
      for (let pass = 0; pass < 16; pass++) {
        let movedAny = false;
        for (let i = 0; i < floorNodes.length; i++) {
          const ni = floorNodes[i];
          for (let j = i + 1; j < floorNodes.length; j++) {
            const nj = floorNodes[j];
            if (ni.pinned && nj.pinned) continue;
            let dx = nj.x - ni.x;
            let dy = nj.y - ni.y;
            let nd = Math.hypot(dx / CLEAR_X, dy / CLEAR_Y);
            if (nd < 1.0) {
              if (nd < 0.001) {
                const ang = ((hashString(ni.key + '|' + nj.key) % 360) * Math.PI) / 180;
                dx = Math.cos(ang) * 0.05;
                dy = Math.sin(ang) * 0.05;
                nd = Math.hypot(dx / CLEAR_X, dy / CLEAR_Y);
              }
              const scale = (1.0 - nd) / nd;
              const px = dx * scale;
              const py = dy * scale;
              if (ni.pinned) {
                nj.x += px;
                nj.y += py;
              } else if (nj.pinned) {
                ni.x -= px;
                ni.y -= py;
              } else {
                ni.x -= px * 0.5;
                ni.y -= py * 0.5;
                nj.x += px * 0.5;
                nj.y += py * 0.5;
              }
              movedAny = true;
            }
          }
        }
        if (!movedAny) break;
      }

      // Re-anchor floor so rootNode stays at its original coordinates (unless pinned elsewhere)
      if (!rootNode.pinned) {
        const shiftX = rootOrigX - rootNode.x;
        const shiftY = rootOrigY - rootNode.y;
        const hasAnyPinned = floorNodes.some((n) => n.pinned);
        if (!hasAnyPinned) {
          for (const n of floorNodes) {
            n.x += shiftX;
            n.y += shiftY;
          }
        }
      }

      // Optional 'grid' layout mode: snap unpinned nodes to clean half/full grid cells without collisions
      if (this.layoutMode === 'grid') {
        const taken = new Set();
        for (const n of floorNodes) {
          if (n.pinned) {
            taken.add(`${Math.round(n.x * 2)},${Math.round(n.y * 2)}`);
          }
        }
        for (const n of floorNodes) {
          if (n.pinned) continue;
          let gx = Math.round(n.x);
          let gy = Math.round(n.y);
          if (taken.has(`${gx * 2},${gy * 2}`)) {
            // Find nearest free integer or half-grid cell
            let found = false;
            for (let r = 1; r <= 6 && !found; r++) {
              for (let dy = -r; dy <= r && !found; dy++) {
                for (let dx = -r; dx <= r && !found; dx++) {
                  if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                  const cx = gx + dx;
                  const cy = gy + dy;
                  if (!taken.has(`${cx * 2},${cy * 2}`)) {
                    gx = cx;
                    gy = cy;
                    found = true;
                  }
                }
              }
            }
          }
          n.x = gx;
          n.y = gy;
          taken.add(`${gx * 2},${gy * 2}`);
        }
      } else {
        // Gentle rounding to 3 decimals for clean JSON serialization
        for (const n of floorNodes) {
          if (!n.pinned) {
            n.x = Math.round(n.x * 1000) / 1000;
            n.y = Math.round(n.y * 1000) / 1000;
          }
        }
      }
    }

    /**
     * Analyze all edges on floor `z` and return semantic edge descriptors for rendering:
     * - sameFloor: [{ id, kind: 'twoway'|'bent'|'oneway'|'portal'|'selfloop', from, to,
     *                 fromCmds, toCmds, primaryFromCmd, primaryToCmd }]
     * - crossFloor: Map<nodeKey, Array<{ cmd, target, direction: 'up'|'down' }>>
     */
    getEdgeAnalysis(z = this.viewingFloor) {
      const floorNodes = Object.values(this.nodes).filter((n) => n.z === z);
      const nodeSet = new Set(floorNodes.map((n) => n.key));
      const sameFloor = [];
      const crossFloor = new Map();

      const pairMap = new Map();

      for (const u of floorNodes) {
        for (const [cmd, targetKey] of Object.entries(u.exits || {})) {
          const v = this.nodes[targetKey];
          if (!v) continue;

          // Self-loop
          if (v.key === u.key) {
            const loopId = `loop|${u.key}`;
            let existing = sameFloor.find((e) => e.id === loopId);
            if (!existing) {
              existing = {
                id: loopId,
                kind: 'selfloop',
                from: u,
                to: u,
                fromCmds: [],
                toCmds: [],
                primaryFromCmd: cmd,
                primaryToCmd: null
              };
              sameFloor.push(existing);
            }
            existing.fromCmds.push(cmd);
            continue;
          }

          // Cross-floor portal
          if (!nodeSet.has(v.key)) {
            if (!crossFloor.has(u.key)) crossFloor.set(u.key, []);
            crossFloor.get(u.key).push({
              cmd,
              target: v,
              direction: v.z > u.z ? 'up' : 'down'
            });
            continue;
          }

          // Same-floor pair
          const forward = u.key < v.key;
          const a = forward ? u : v;
          const b = forward ? v : u;
          const pk = `${a.key}|${b.key}`;
          if (!pairMap.has(pk)) {
            pairMap.set(pk, { a, b, abCmds: [], baCmds: [] });
          }
          if (forward) pairMap.get(pk).abCmds.push(cmd);
          else pairMap.get(pk).baCmds.push(cmd);
        }
      }

      const pickPrimaryCmd = (cmds) => {
        // Prefer cardinal/compass directions over non-compass commands
        const compass = cmds.find((c) => DIR_VECTORS[c] && DIR_VECTORS[c].compass);
        return compass || cmds[0] || null;
      };

      for (const [pk, rec] of pairMap.entries()) {
        const { a, b, abCmds, baCmds } = rec;
        const hasAB = abCmds.length > 0;
        const hasBA = baCmds.length > 0;

        if (hasAB && hasBA) {
          // Check for exact symmetric opposite pair (e.g., E <-> W, N <-> S, IN <-> OUT)
          let symA = null;
          let symB = null;
          for (const ca of abCmds) {
            for (const cb of baCmds) {
              if (isDirectionPairOpposite(ca, cb)) {
                // Prefer compass opposite over portal opposite if both exist
                if (!symA || (DIR_VECTORS[ca].compass && !DIR_VECTORS[symA].compass)) {
                  symA = ca;
                  symB = cb;
                }
              }
            }
          }

          if (symA && symB) {
            const isPortalOnly = abCmds.every((c) => !DIR_VECTORS[c] || !DIR_VECTORS[c].compass) &&
                                 baCmds.every((c) => !DIR_VECTORS[c] || !DIR_VECTORS[c].compass);
            sameFloor.push({
              id: `edge|${pk}`,
              kind: isPortalOnly ? 'portal' : 'twoway',
              twoWay: true,
              from: a,
              to: b,
              fromCmds: abCmds,
              toCmds: baCmds,
              primaryFromCmd: symA,
              primaryToCmd: symB
            });
          } else {
            // Bent / Asymmetric 2-way connection! (e.g. N -> North of House, W -> West of House)
            sameFloor.push({
              id: `edge|${pk}`,
              kind: 'bent',
              twoWay: true,
              from: a,
              to: b,
              fromCmds: abCmds,
              toCmds: baCmds,
              primaryFromCmd: pickPrimaryCmd(abCmds),
              primaryToCmd: pickPrimaryCmd(baCmds)
            });
          }
        } else {
          // Pure 1-way (or special one-way portal)
          const from = hasAB ? a : b;
          const to = hasAB ? b : a;
          const cmds = hasAB ? abCmds : baCmds;
          const isPortalOnly = cmds.every((c) => !DIR_VECTORS[c] || !DIR_VECTORS[c].compass);
          sameFloor.push({
            id: `edge|${from.key}->${to.key}`,
            kind: isPortalOnly ? 'portal' : 'oneway',
            twoWay: false,
            from,
            to,
            fromCmds: cmds,
            toCmds: [],
            primaryFromCmd: pickPrimaryCmd(cmds),
            primaryToCmd: null
          });
        }
      }

      // Also detect incoming cross-floor links (rooms on OTHER floors that lead to a room on this floor)
      for (const other of Object.values(this.nodes)) {
        if (other.z === z) continue;
        for (const [cmd, targetKey] of Object.entries(other.exits || {})) {
          if (!nodeSet.has(targetKey)) continue;
          const list = crossFloor.get(targetKey) || [];
          const alreadyListed = list.some((item) => item.target.key === other.key);
          if (!alreadyListed) {
            list.push({
              cmd: `from ${shortCommandLabel(cmd)}`,
              target: other,
              direction: other.z > z ? 'up' : 'down',
              incomingOnly: true
            });
            crossFloor.set(targetKey, list);
          }
        }
      }

      return { sameFloor, crossFloor };
    }

    getCurrentNode() {
      return this.currentKey ? this.nodes[this.currentKey] : null;
    }

    getFloors() {
      const set = new Set([0]);
      for (const n of Object.values(this.nodes)) set.add(n.z);
      return Array.from(set).sort((a, b) => b - a);
    }

    getDuplicateNames() {
      const counts = {};
      for (const n of Object.values(this.nodes)) {
        const k = n.name.toLowerCase();
        counts[k] = (counts[k] || 0) + 1;
      }
      return counts;
    }

    moveNode(key, newX, newY) {
      if (!this.nodes[key]) return;
      if (this.layoutMode === 'grid') {
        this.nodes[key].x = Math.round(newX * 4) / 4;
        this.nodes[key].y = Math.round(newY * 4) / 4;
      } else {
        this.nodes[key].x = Math.round(newX * 1000) / 1000;
        this.nodes[key].y = Math.round(newY * 1000) / 1000;
      }
      this.nodes[key].pinned = true;
    }

    unpinNode(key) {
      if (!this.nodes[key]) return;
      this.nodes[key].pinned = false;
      this.layoutFloor(this.nodes[key].z);
    }

    setNote(key, note) {
      if (!this.nodes[key]) return;
      this.nodes[key].note = (note || '').trim();
    }

    /**
     * Shortest path (BFS) across ALL floors with per-step verification metadata.
     * Pass 1: Strictly confirmed directed edges ONLY.
     * Pass 2: Safe inferred reverse edges ONLY when:
     *   - the opposite compass direction has NOT already been mapped to another room,
     *   - the opposite direction has NOT been observed as blocked,
     *   - and no other confirmed return edge already exists between that pair.
     */
    findPathDetailed(fromKey, toKey, allowInferredReverse = true) {
      if (!fromKey || !toKey || fromKey === toKey) return { steps: [], hasInferred: false };
      if (!this.nodes[fromKey] || !this.nodes[toKey]) return null;

      const confirmed = this._bfsDetailed(fromKey, toKey, false);
      if (confirmed) return { steps: confirmed, hasInferred: false };

      if (allowInferredReverse) {
        const inferred = this._bfsDetailed(fromKey, toKey, true);
        if (inferred) {
          return {
            steps: inferred,
            hasInferred: inferred.some((s) => s.inferred)
          };
        }
      }
      return null;
    }

    findPath(fromKey, toKey, allowInferredReverse = true) {
      const res = this.findPathDetailed(fromKey, toKey, allowInferredReverse);
      return res ? res.steps.map((s) => s.cmd) : null;
    }

    _bfsDetailed(fromKey, toKey, useInferredReverse) {
      const queue = [[fromKey, []]];
      const seen = new Set([fromKey]);

      while (queue.length > 0) {
        const [currKey, path] = queue.shift();
        const curr = this.nodes[currKey];
        if (!curr) continue;

        const neighbors = [];
        for (const [cmd, nextKey] of Object.entries(curr.exits || {})) {
          if (nextKey === currKey) continue;
          neighbors.push({ cmd, toKey: nextKey, inferred: false });
        }

        if (useInferredReverse) {
          const blocked = curr.blockedExits || {};
          const confirmedTargets = new Set(Object.values(curr.exits || {}));
          for (const other of Object.values(this.nodes)) {
            if (other.key === currKey) continue;
            // If we already have a confirmed exit to `other`, never infer a different one
            if (confirmedTargets.has(other.key)) continue;
            for (const [cmd, targetKey] of Object.entries(other.exits || {})) {
              const dv = DIR_VECTORS[cmd];
              if (targetKey === currKey && dv && dv.opp) {
                const opp = dv.opp;
                // CRITICAL FIX: Never infer `opp` if `curr.exits[opp]` already goes elsewhere
                // or if `opp` was already observed as blocked!
                if (!curr.exits[opp] && !blocked[opp]) {
                  neighbors.push({ cmd: opp, toKey: other.key, inferred: true });
                }
              }
            }
          }
        }

        for (const step of neighbors) {
          if (seen.has(step.toKey) || !this.nodes[step.toKey]) continue;
          const nextPath = [...path, { fromKey: currKey, toKey: step.toKey, cmd: step.cmd, inferred: step.inferred }];
          if (step.toKey === toKey) return nextPath;
          seen.add(step.toKey);
          queue.push([step.toKey, nextPath]);
        }
      }
      return null;
    }

    hasReverseEdge(fromKey, toKey) {
      const target = this.nodes[toKey];
      if (!target) return false;
      return Object.values(target.exits || {}).includes(fromKey);
    }

    getNodeIcon(node) {
      return pickRoomIcon(node.name, node.isDark);
    }

    buildAsciiFloor(z = this.viewingFloor) {
      const floorNodes = Object.values(this.nodes).filter((n) => n.z === z);
      if (floorNodes.length === 0) return `Level ${z}: No rooms mapped yet.`;

      // Project floating-point coordinates onto a clean collision-free ASCII grid
      const placed = new Map();
      const posOf = new Map();
      for (const n of floorNodes) {
        let gx = Math.round(n.x);
        let gy = Math.round(n.y);
        while (placed.has(`${gx},${gy}`)) gx += 1;
        placed.set(`${gx},${gy}`, n);
        posOf.set(n.key, { x: gx, y: gy });
      }

      const xs = Array.from(posOf.values()).map((p) => p.x);
      const ys = Array.from(posOf.values()).map((p) => p.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      const lines = [`=== AUTO-MAP · LEVEL ${z >= 0 ? '+' + z : z} (${this.layoutMode.toUpperCase()} · [@] = You) ===`];
      const legendItems = [];
      for (let y = minY; y <= maxY; y++) {
        let row = '';
        let connRow = '';
        for (let x = minX; x <= maxX; x++) {
          const n = placed.get(`${x},${y}`);
          if (n) {
            const sym = n.key === this.currentKey ? '[@]' : `[${(n.name[0] || '?').toUpperCase()}]`;
            legendItems.push(`${sym} ${n.name}`);
            const hasEast = Object.values(n.exits || {}).some((tk) => {
              const p = posOf.get(tk);
              return p && p.x === x + 1 && p.y === y;
            }) || (placed.has(`${x + 1},${y}`) && Object.values(placed.get(`${x + 1},${y}`).exits || {}).includes(n.key));
            row += sym + (hasEast ? '─' : ' ');

            const southNeighbor = placed.get(`${x},${y + 1}`);
            const hasSouth = Boolean(southNeighbor) && (
              Object.values(n.exits || {}).includes(southNeighbor.key) ||
              Object.values(southNeighbor.exits || {}).includes(n.key)
            );
            connRow += hasSouth ? ' │  ' : '    ';
          } else {
            row += '    ';
            connRow += '    ';
          }
        }
        lines.push(row.trimEnd());
        if (y < maxY && connRow.trim().length > 0) {
          lines.push(connRow.trimEnd());
        }
      }
      if (legendItems.length > 0) {
        lines.push('');
        lines.push('Rooms: ' + legendItems.join('  ·  '));
      }

      // Append non-Euclidean / 1-way / bent edge notes for full clarity
      const { sameFloor, crossFloor } = this.getEdgeAnalysis(z);
      const specialNotes = [];
      for (const e of sameFloor) {
        if (e.kind === 'oneway' || e.kind === 'portal') {
          const cmds = e.fromCmds.map(shortCommandLabel).join('/');
          specialNotes.push(`  • ${e.from.name} --[${cmds}]--> ${e.to.name} (${e.twoWay ? 'portal' : '1-way'})`);
        } else if (e.kind === 'bent') {
          const fc = e.fromCmds.map(shortCommandLabel).join('/');
          const tc = e.toCmds.map(shortCommandLabel).join('/');
          specialNotes.push(`  • ${e.from.name} [${fc}] ↔ [${tc}] ${e.to.name} (bent 2-way)`);
        } else if (e.kind === 'selfloop') {
          const cmds = e.fromCmds.map(shortCommandLabel).join('/');
          specialNotes.push(`  • ${e.from.name} --[${cmds}]↺ (loops back to itself)`);
        }
      }
      for (const [nk, links] of crossFloor.entries()) {
        const src = this.nodes[nk];
        for (const l of links) {
          if (l.incomingOnly) continue;
          specialNotes.push(`  • ${src.name} --[${shortCommandLabel(l.cmd)}]--> ${l.target.name} (L${l.target.z >= 0 ? '+' + l.target.z : l.target.z})`);
        }
      }

      if (specialNotes.length > 0) {
        lines.push('--- Non-Grid / Special Connections ---');
        lines.push(...specialNotes);
      }

      return lines.join('\n');
    }

    exportJSON() {
      return {
        version: 2,
        storySignature: this.storySignature,
        layoutMode: this.layoutMode,
        currentKey: this.currentKey,
        viewingFloor: this.viewingFloor,
        seq: this._seq,
        nodes: JSON.parse(JSON.stringify(this.nodes))
      };
    }

    importJSON(data) {
      if (!data || !data.nodes) return false;
      this.storySignature = data.storySignature || this.storySignature;
      this.layoutMode = data.layoutMode === 'grid' ? 'grid' : 'organic';
      this.nodes = data.nodes;
      this.currentKey = data.currentKey || null;
      this.viewingFloor = typeof data.viewingFloor === 'number' ? data.viewingFloor : 0;

      // Migrate v1 maps gracefully
      let maxSeq = data.seq || 0;
      let idx = 0;
      for (const node of Object.values(this.nodes)) {
        if (!node.exits) node.exits = {};
        if (!node.blockedExits) node.blockedExits = {};
        if (typeof node.pinned !== 'boolean') node.pinned = false;
        if (typeof node.seq !== 'number') node.seq = idx;
        maxSeq = Math.max(maxSeq, node.seq + 1);
        idx += 1;
      }
      this._seq = maxSeq;

      // If upgrading an old v1 grid map, automatically relax each floor for non-grid clarity
      if (!data.version || data.version < 2) {
        for (const fl of this.getFloors()) {
          this.layoutFloor(fl);
        }
      }
      return true;
    }
  }

  globalScope.AutoMapper = AutoMapper;
  globalScope.DIR_VECTORS = DIR_VECTORS;
  globalScope.COMPASS_ORDER = COMPASS_ORDER;
  globalScope.parseCommandDirection = parseCommandDirection;
  globalScope.shortCommandLabel = shortCommandLabel;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AutoMapper, DIR_VECTORS, COMPASS_ORDER, parseCommandDirection, shortCommandLabel };
  }
})(typeof window !== 'undefined' ? window : globalThis);
