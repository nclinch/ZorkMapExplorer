/* ==========================================================================
   Zork Map Explorer — UI Controller
   Connects ZMachine VM + Dynamic 3D AutoMapper + Live SVG Map + HUD.
   ========================================================================== */

(function () {
  'use strict';

  const APP_VERSION = 'v2.2';
  const GITHUB_OWNER = 'nclinch';
  const GITHUB_REPO = 'ZorkMapExplorer';
  const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
  const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
  const GITHUB_TAGS_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/tags`;
  const RELEASE_FILES = [
    'index.html',
    'style.css',
    'app.js',
    'automapper.js',
    'zmachine.js',
    'demo_story.js',
    'README.md',
    'LICENSE'
  ];

  function compareVersions(a, b) {
    const parse = (v) =>
      String(v || '0')
        .trim()
        .replace(/^v/i, '')
        .split('-')[0]
        .split('.')
        .map((n) => parseInt(n, 10) || 0);
    const pa = parse(a);
    const pb = parse(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
  }

  const STEP_X = 148;
  const STEP_Y = 112;
  const CARD_W = 104;
  const CARD_H = 54;
  const HALF_W = CARD_W / 2;
  const HALF_H = CARD_H / 2;
  const SQRT1_2 = Math.SQRT1_2;

  // Trizbort-style 8-compass anchor ports along the perimeter of each room card
  const COMPASS_PORTS = {
    north:     { ox:  0,       oy: -HALF_H,     nx:  0,        ny: -1       },
    northeast: { ox:  42,      oy: -HALF_H + 3, nx:  SQRT1_2,  ny: -SQRT1_2 },
    east:      { ox:  HALF_W,  oy:  0,          nx:  1,        ny:  0       },
    southeast: { ox:  42,      oy:  HALF_H - 3, nx:  SQRT1_2,  ny:  SQRT1_2 },
    south:     { ox:  0,       oy:  HALF_H,     nx:  0,        ny:  1       },
    southwest: { ox: -42,      oy:  HALF_H - 3, nx: -SQRT1_2,  ny:  SQRT1_2 },
    west:      { ox: -HALF_W,  oy:  0,          nx: -1,        ny:  0       },
    northwest: { ox: -42,      oy: -HALF_H + 3, nx: -SQRT1_2,  ny: -SQRT1_2 }
  };

  function evalCubic(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    return {
      x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
      y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y
    };
  }

  function pickFacingPort(fromCx, fromCy, toCx, toCy) {
    const dx = toCx - fromCx;
    const dy = toCy - fromCy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    let bestDir = 'east';
    let bestDot = -Infinity;
    for (const [dir, p] of Object.entries(COMPASS_PORTS)) {
      const dot = p.nx * ux + p.ny * uy;
      if (dot > bestDot) {
        bestDot = dot;
        bestDir = dir;
      }
    }
    return { dir: bestDir, ...COMPASS_PORTS[bestDir] };
  }

  function getPortForCommand(cmd, fromCx, fromCy, toCx, toCy) {
    if (cmd && COMPASS_PORTS[cmd]) {
      return { dir: cmd, ...COMPASS_PORTS[cmd] };
    }
    return pickFacingPort(fromCx, fromCy, toCx, toCy);
  }

  function countBoxHits(samples, obstacles, padX = HALF_W + 11, padY = HALF_H + 11) {
    let hits = 0;
    for (const pt of samples) {
      for (const box of obstacles) {
        if (Math.abs(pt.x - box.cx) < padX && Math.abs(pt.y - box.cy) < padY) {
          hits += 1;
          break;
        }
      }
    }
    return hits;
  }

  /**
   * Build a clean, port-anchored, obstacle-aware SVG path between two room cards.
   * Returns { d, p0, p3, mid, labelFrom, labelTo, isCurved }.
   */
  function buildSmartEdgePath(fromCx, fromCy, fromPort, toCx, toCy, toPort, obstacles, kind, hasArrowEnd) {
    const p0 = { x: fromCx + fromPort.ox, y: fromCy + fromPort.oy };
    const pullBack = hasArrowEnd ? 5 : 0;
    const p3 = {
      x: toCx + toPort.ox + toPort.nx * pullBack,
      y: toCy + toPort.oy + toPort.ny * pullBack
    };

    const dx = p3.x - p0.x;
    const dy = p3.y - p0.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    // Straight line allowed ONLY for aligned symmetric 2-way corridors with zero obstacles
    const dot0 = fromPort.nx * ux + fromPort.ny * uy;
    const dot3 = toPort.nx * (-ux) + toPort.ny * (-uy);
    if (kind === 'twoway' && dot0 > 0.92 && dot3 > 0.92) {
      const straightSamples = [];
      for (let i = 1; i <= 9; i++) {
        const t = i / 10;
        straightSamples.push({ x: p0.x + dx * t, y: p0.y + dy * t });
      }
      if (countBoxHits(straightSamples, obstacles) === 0) {
        return {
          d: `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} L ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`,
          p0,
          p3,
          mid: { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2 },
          labelFrom: { x: p0.x + dx * 0.25, y: p0.y + dy * 0.25 },
          labelTo: { x: p0.x + dx * 0.75, y: p0.y + dy * 0.75 },
          isCurved: false
        };
      }
    }

    // Smooth cubic Bézier emerging cleanly along each port's outward normal
    const handle = Math.max(30, Math.min(96, dist * 0.36));
    let bestC1 = { x: p0.x + fromPort.nx * handle, y: p0.y + fromPort.ny * handle };
    let bestC2 = { x: p3.x + toPort.nx * handle, y: p3.y + toPort.ny * handle };

    const sampleCubic = (c1, c2) => {
      const pts = [];
      for (let i = 1; i <= 11; i++) {
        pts.push(evalCubic(p0, c1, c2, p3, i / 12));
      }
      return pts;
    };

    let bestHits = countBoxHits(sampleCubic(bestC1, bestC2), obstacles);

    // If the natural curve clips an intermediate room card, bow cleanly around it!
    if (bestHits > 0) {
      const perpX = -uy;
      const perpY = ux;
      for (const offset of [56, 98, 144, 192]) {
        let foundClean = false;
        for (const sign of [1, -1]) {
          const c1 = {
            x: p0.x + fromPort.nx * Math.max(34, handle * 0.75) + perpX * offset * sign,
            y: p0.y + fromPort.ny * Math.max(34, handle * 0.75) + perpY * offset * sign
          };
          const c2 = {
            x: p3.x + toPort.nx * Math.max(34, handle * 0.75) + perpX * offset * sign,
            y: p3.y + toPort.ny * Math.max(34, handle * 0.75) + perpY * offset * sign
          };
          const hits = countBoxHits(sampleCubic(c1, c2), obstacles);
          if (hits < bestHits) {
            bestHits = hits;
            bestC1 = c1;
            bestC2 = c2;
            if (hits === 0) {
              foundClean = true;
              break;
            }
          }
        }
        if (foundClean) break;
      }
    }

    return {
      d: `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${bestC1.x.toFixed(1)} ${bestC1.y.toFixed(1)}, ${bestC2.x.toFixed(1)} ${bestC2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`,
      p0,
      p3,
      mid: evalCubic(p0, bestC1, bestC2, p3, 0.5),
      labelFrom: evalCubic(p0, bestC1, bestC2, p3, 0.24),
      labelTo: evalCubic(p0, bestC1, bestC2, p3, 0.76),
      isCurved: true
    };
  }

  /* ---------- Subtle Web Audio SFX ---------- */
  class SoundFX {
    constructor() {
      this.enabled = true;
      this.ctx = null;
    }
    _ensure() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    _tone(freq, dur, type = 'sine', vol = 0.05, delay = 0) {
      const ctx = this._ensure();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur);
    }
    step() { this._tone(310, 0.055, 'triangle', 0.04); }
    discover() {
      this._tone(523.25, 0.08, 'sine', 0.055, 0);
      this._tone(659.25, 0.12, 'sine', 0.055, 0.06);
    }
    save() {
      this._tone(440, 0.08, 'triangle', 0.05, 0);
      this._tone(660, 0.14, 'triangle', 0.055, 0.07);
    }
    error() { this._tone(185, 0.11, 'sawtooth', 0.04); }
  }

  /* ---------- Web Speech API Voice Narrator ---------- */
  const VOICE_SETTINGS_KEY = 'zorkmap_voice_v1';

  class VoiceNarrator {
    constructor(onSpeakingChange = () => {}) {
      this.onSpeakingChange = onSpeakingChange;
      this.supported =
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined';
      this.speaking = false;
      this._seq = 0;
      this.voices = [];

      // Default persisted settings
      this.autoRead = false;
      this.voiceURI = '';
      this.rate = 1.0;
      this.barVisible = true;
      this.loadSettings();
    }

    loadSettings() {
      try {
        const raw = localStorage.getItem(VOICE_SETTINGS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (typeof parsed.autoRead === 'boolean') this.autoRead = parsed.autoRead;
        if (typeof parsed.voiceURI === 'string') this.voiceURI = parsed.voiceURI;
        if (typeof parsed.rate === 'number' && parsed.rate >= 0.5 && parsed.rate <= 2.0) {
          this.rate = parsed.rate;
        }
        if (typeof parsed.barVisible === 'boolean') this.barVisible = parsed.barVisible;
      } catch (_) {}
    }

    saveSettings() {
      try {
        localStorage.setItem(
          VOICE_SETTINGS_KEY,
          JSON.stringify({
            autoRead: this.autoRead,
            voiceURI: this.voiceURI,
            rate: this.rate,
            barVisible: this.barVisible
          })
        );
      } catch (_) {}
    }

    refreshVoices() {
      if (!this.supported) return [];
      const list = window.speechSynthesis.getVoices() || [];
      // Sort English voices first, preferring Natural/Online/Neural voices
      const scoreVoice = (v) => {
        let s = 0;
        if (/^en\b/i.test(v.lang)) s += 100;
        if (/en-US/i.test(v.lang)) s += 10;
        if (/natural|neural|online/i.test(v.name)) s += 30;
        if (v.default) s += 5;
        return s;
      };
      this.voices = list.slice().sort((a, b) => scoreVoice(b) - scoreVoice(a) || a.name.localeCompare(b.name));
      return this.voices;
    }

    getSelectedVoice() {
      if (!this.voices.length) this.refreshVoices();
      if (this.voiceURI) {
        const exact = this.voices.find((v) => v.voiceURI === this.voiceURI);
        if (exact) return exact;
      }
      return this.voices.find((v) => /^en\b/i.test(v.lang)) || this.voices[0] || null;
    }

    cleanText(raw) {
      return String(raw || '')
        .replace(/\n?>\s*$/, '')
        .replace(/[=\-*_]{3,}/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\n{2,}/g, '. ')
        .replace(/\n/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    chunkText(text, maxLen = 240) {
      if (text.length <= maxLen) return [text];
      const sentences = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
      const chunks = [];
      let buf = '';
      for (const s of sentences) {
        const part = s.trim();
        if (!part) continue;
        if (buf.length + part.length + 1 <= maxLen) {
          buf = buf ? `${buf} ${part}` : part;
        } else {
          if (buf) chunks.push(buf);
          if (part.length <= maxLen) {
            buf = part;
          } else {
            // Split very long sentence cleanly on word boundaries
            const words = part.split(/\s+/);
            buf = '';
            for (const w of words) {
              if (buf.length + w.length + 1 <= maxLen) {
                buf = buf ? `${buf} ${w}` : w;
              } else {
                if (buf) chunks.push(buf);
                buf = w;
              }
            }
          }
        }
      }
      if (buf) chunks.push(buf);
      return chunks;
    }

    stop() {
      this._seq += 1;
      if (this.supported) {
        try { window.speechSynthesis.cancel(); } catch (_) {}
      }
      if (this.speaking) {
        this.speaking = false;
        this.onSpeakingChange(false);
      }
    }

    speak(rawText) {
      if (!this.supported) return false;
      const cleaned = this.cleanText(rawText);
      if (!cleaned) return false;

      this.stop();
      const mySeq = ++this._seq;
      const voice = this.getSelectedVoice();
      const chunks = this.chunkText(cleaned);

      this.speaking = true;
      this.onSpeakingChange(true);

      chunks.forEach((chunk, idx) => {
        const utt = new SpeechSynthesisUtterance(chunk);
        if (voice) utt.voice = voice;
        utt.rate = this.rate;
        if (idx === chunks.length - 1) {
          utt.onend = () => {
            if (this._seq === mySeq) {
              this.speaking = false;
              this.onSpeakingChange(false);
            }
          };
        }
        utt.onerror = () => {
          if (this._seq === mySeq) {
            this.speaking = false;
            this.onSpeakingChange(false);
          }
        };
        window.speechSynthesis.speak(utt);
      });
      return true;
    }
  }

  class ZorkMapApp {
    constructor() {
      this.sound = new SoundFX();
      this.voice = new VoiceNarrator((isSpeaking) => this.syncVoiceSpeakingState(isSpeaking));
      this.lastStoryEntryText = '';
      this.currentSelectionText = '';
      this._suppressAutoRead = false;
      this.vm = null;
      this.mapper = null;
      this.storyFileName = '';
      this.lastOutputChunk = '';
      this.pendingCommand = null;
      this.liveInfo = null;
      this.reportedScoreOverride = null;
      this.reportedScoreBase = null;
      this.reportedInventoryItems = [];

      this.history = [];
      this.historyIdx = -1;
      this.walkTimer = null;

      // Session-learned object knowledge for smart suggestions
      this.openedIds = new Set();
      this.immovableIds = new Set();
      this.litIds = new Set();
      this.revealedChildIds = new Set();
      this.readIds = new Set();
      this.wornIds = new Set();
      this.unopenableIds = new Set();

      // Map camera & drag state
      this.arrangeMode = false;
      this.showAllLabels = false;
      this.draggingNodeKey = null;
      this.editingNoteKey = null;
      this.latestRelease = null;
      this.cam = { x: 0, y: 0, zoom: 1, dragging: false, startX: 0, startY: 0, origX: 0, origY: 0 };

      this.cacheDom();
      this.bindEvents();
      this.setControlsEnabled(false);
      this.initVoiceUI();
      this.initVersionUI();
    }

    cacheDom() {
      this.el = {
        storyFileInput: document.getElementById('storyFileInput'),
        saveFileInput: document.getElementById('saveFileInput'),
        dropOverlay: document.getElementById('dropOverlay'),
        inlineDropZone: document.getElementById('inlineDropZone'),
        launcherCard: document.getElementById('launcherCard'),
        storyVersionBadge: document.getElementById('storyVersionBadge'),
        statusRoomName: document.getElementById('statusRoomName'),
        metricScoreLabel: document.getElementById('metricScoreLabel'),
        metricScore: document.getElementById('metricScore'),
        metricMovesLabel: document.getElementById('metricMovesLabel'),
        metricMoves: document.getElementById('metricMoves'),
        metricMapped: document.getElementById('metricMapped'),
        storyMetaLabel: document.getElementById('storyMetaLabel'),
        btnLoadFile: document.getElementById('btnLoadFile'),
        btnLoadDemo: document.getElementById('btnLoadDemo'),
        btnLauncherDemo: document.getElementById('btnLauncherDemo'),
        btnDownloadDemo: document.getElementById('btnDownloadDemo'),
        btnQuickSave: document.getElementById('btnQuickSave'),
        btnQuickRestore: document.getElementById('btnQuickRestore'),
        btnSound: document.getElementById('btnSound'),
        soundIcon: document.getElementById('soundIcon'),
        btnVoiceToggle: document.getElementById('btnVoiceToggle'),
        voiceSpeakingDot: document.getElementById('voiceSpeakingDot'),
        voiceBar: document.getElementById('voiceBar'),
        btnVoiceAuto: document.getElementById('btnVoiceAuto'),
        btnReadLast: document.getElementById('btnReadLast'),
        btnReadSelection: document.getElementById('btnReadSelection'),
        btnVoiceStop: document.getElementById('btnVoiceStop'),
        voiceSelect: document.getElementById('voiceSelect'),
        voiceRate: document.getElementById('voiceRate'),
        btnCmdLook: document.getElementById('btnCmdLook'),
        btnCmdInv: document.getElementById('btnCmdInv'),
        btnAsciiMap: document.getElementById('btnAsciiMap'),
        btnClearLog: document.getElementById('btnClearLog'),
        upperWindow: document.getElementById('upperWindow'),
        consoleLog: document.getElementById('consoleLog'),
        quickActions: document.getElementById('quickActions'),
        commandForm: document.getElementById('commandForm'),
        commandInput: document.getElementById('commandInput'),
        autocompleteGhost: document.getElementById('autocompleteGhost'),
        btnSendCmd: document.getElementById('btnSendCmd'),
        floorTabs: document.getElementById('floorTabs'),
        mapViewport: document.getElementById('mapViewport'),
        liveMapSvg: document.getElementById('liveMapSvg'),
        mapCamera: document.getElementById('mapCamera'),
        mapEdges: document.getElementById('mapEdges'),
        mapNodes: document.getElementById('mapNodes'),
        mapPlayer: document.getElementById('mapPlayer'),
        mapTooltip: document.getElementById('mapTooltip'),
        mapHintBar: document.getElementById('mapHintBar'),
        btnZoomIn: document.getElementById('btnZoomIn'),
        btnZoomOut: document.getElementById('btnZoomOut'),
        btnRecenter: document.getElementById('btnRecenter'),
        btnFitMap: document.getElementById('btnFitMap'),
        btnAutoLayout: document.getElementById('btnAutoLayout'),
        btnLayoutMode: document.getElementById('btnLayoutMode'),
        btnEdgeLabels: document.getElementById('btnEdgeLabels'),
        btnArrangeMode: document.getElementById('btnArrangeMode'),
        mapModeBadge: document.getElementById('mapModeBadge'),
        compassLook: document.getElementById('compassLook'),
        inventoryList: document.getElementById('inventoryList'),
        invCount: document.getElementById('invCount'),
        roomObjectsList: document.getElementById('roomObjectsList'),
        roomObjCount: document.getElementById('roomObjCount'),
        btnToolSave: document.getElementById('btnToolSave'),
        btnToolRestore: document.getElementById('btnToolRestore'),
        btnExportSave: document.getElementById('btnExportSave'),
        btnImportSave: document.getElementById('btnImportSave'),
        btnExportSvg: document.getElementById('btnExportSvg'),
        btnClearMap: document.getElementById('btnClearMap'),
        btnRestartStory: document.getElementById('btnRestartStory'),
        btnShowLauncher: document.getElementById('btnShowLauncher'),
        btnSaveDocs: document.getElementById('btnSaveDocs'),
        saveDocsModal: document.getElementById('saveDocsModal'),
        btnSaveDocsClose: document.getElementById('btnSaveDocsClose'),
        btnSaveDocsOk: document.getElementById('btnSaveDocsOk'),
        noteModal: document.getElementById('noteModal'),
        noteModalTitle: document.getElementById('noteModalTitle'),
        noteInput: document.getElementById('noteInput'),
        btnNoteCancel: document.getElementById('btnNoteCancel'),
        btnNoteSave: document.getElementById('btnNoteSave'),
        appVersionBadge: document.getElementById('appVersionBadge'),
        btnAbout: document.getElementById('btnAbout'),
        aboutUpdateDot: document.getElementById('aboutUpdateDot'),
        aboutModal: document.getElementById('aboutModal'),
        btnAboutClose: document.getElementById('btnAboutClose'),
        aboutCurrentVersion: document.getElementById('aboutCurrentVersion'),
        aboutLatestVersion: document.getElementById('aboutLatestVersion'),
        aboutUpdateStatus: document.getElementById('aboutUpdateStatus'),
        aboutReleaseBox: document.getElementById('aboutReleaseBox'),
        aboutReleaseName: document.getElementById('aboutReleaseName'),
        aboutReleaseDate: document.getElementById('aboutReleaseDate'),
        aboutReleaseNotes: document.getElementById('aboutReleaseNotes'),
        btnCheckUpdates: document.getElementById('btnCheckUpdates'),
        btnInstallZip: document.getElementById('btnInstallZip'),
        btnInstallFolder: document.getElementById('btnInstallFolder'),
        aboutInstallProgress: document.getElementById('aboutInstallProgress'),
        aboutPsBox: document.getElementById('aboutPsBox'),
        aboutPsCmd: document.getElementById('aboutPsCmd'),
        btnCopyPsCmd: document.getElementById('btnCopyPsCmd'),
        aboutRepoLink: document.getElementById('aboutRepoLink'),
        aboutReleasesLink: document.getElementById('aboutReleasesLink')
      };
    }

    bindEvents() {
      // File loading triggers
      this.el.btnLoadFile.addEventListener('click', () => this.el.storyFileInput.click());
      this.el.inlineDropZone.addEventListener('click', () => this.el.storyFileInput.click());
      this.el.inlineDropZone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') this.el.storyFileInput.click();
      });

      this.el.storyFileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) this.loadStoryFile(file);
        this.el.storyFileInput.value = '';
      });

      // Global Drag & Drop
      let dragCounter = 0;
      window.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragCounter += 1;
        this.el.dropOverlay.classList.remove('hidden');
      });
      window.addEventListener('dragover', (e) => e.preventDefault());
      window.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dragCounter = Math.max(0, dragCounter - 1);
        if (dragCounter === 0) this.el.dropOverlay.classList.add('hidden');
      });
      window.addEventListener('drop', (e) => {
        e.preventDefault();
        dragCounter = 0;
        this.el.dropOverlay.classList.add('hidden');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) this.loadStoryFile(file);
      });

      // Demo triggers
      this.el.btnLoadDemo.addEventListener('click', () => this.loadBuiltInDemo());
      this.el.btnLauncherDemo.addEventListener('click', () => this.loadBuiltInDemo());
      this.el.btnDownloadDemo.addEventListener('click', () => this.downloadDemoZ3());

      // Console form
      this.el.commandForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.cancelAutoWalk();
        if (!this.vm || !this.vm.waitingFor || this.vm.halted) return;
        const val = this.el.commandInput.value.trim();
        if (!val) {
          this.sendCommand('');
          return;
        }
        this.history.unshift(val);
        this.historyIdx = -1;
        this.el.commandInput.value = '';
        this.el.autocompleteGhost.textContent = '';
        this.sendCommand(val);
      });

      this.el.commandInput.addEventListener('input', () => this.updateAutocomplete());
      this.el.commandInput.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          const ghost = this.el.autocompleteGhost.textContent;
          if (ghost) {
            e.preventDefault();
            this.el.commandInput.value = ghost;
            this.el.autocompleteGhost.textContent = '';
          }
        } else if (e.key === 'ArrowUp' && this.history.length > 0) {
          e.preventDefault();
          this.historyIdx = Math.min(this.historyIdx + 1, this.history.length - 1);
          this.el.commandInput.value = this.history[this.historyIdx];
          this.updateAutocomplete();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (this.historyIdx > 0) {
            this.historyIdx -= 1;
            this.el.commandInput.value = this.history[this.historyIdx];
          } else {
            this.historyIdx = -1;
            this.el.commandInput.value = '';
          }
          this.updateAutocomplete();
        }
      });

      // Header & Pane Tools
      this.el.btnQuickSave.addEventListener('click', () => this.quickSave());
      this.el.btnQuickRestore.addEventListener('click', () => this.quickRestore());
      this.el.btnCmdLook.addEventListener('click', () => this.sendCommand('look'));
      this.el.btnCmdInv.addEventListener('click', () => this.sendCommand(this.resolveInventoryCommand()));
      this.el.btnAsciiMap.addEventListener('click', () => this.printAsciiMap());
      this.el.btnClearLog.addEventListener('click', () => this.clearLog());
      this.el.btnSound.addEventListener('click', () => {
        this.sound.enabled = !this.sound.enabled;
        this.el.soundIcon.textContent = this.sound.enabled ? '🔊' : '🔇';
        this.el.btnSound.setAttribute('aria-pressed', String(this.sound.enabled));
      });

      // Compass buttons
      document.querySelectorAll('.c-btn[data-dir]').forEach((btn) => {
        btn.addEventListener('click', () => this.sendCommand(btn.dataset.dir));
      });
      this.el.compassLook.addEventListener('click', () => this.sendCommand('look'));

      // HUD tabs
      document.querySelectorAll('.hud-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
          document.querySelectorAll('.hud-tab').forEach((t) => t.classList.remove('active'));
          document.querySelectorAll('.hud-body').forEach((b) => b.classList.remove('active'));
          tab.classList.add('active');
          document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
        });
      });

      // Saves & Map tools
      this.el.btnToolSave.addEventListener('click', () => this.quickSave());
      this.el.btnToolRestore.addEventListener('click', () => this.quickRestore());
      this.el.btnExportSave.addEventListener('click', () => this.exportSaveFile());
      this.el.btnImportSave.addEventListener('click', () => this.el.saveFileInput.click());
      this.el.saveFileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) this.importSaveFile(file);
        this.el.saveFileInput.value = '';
      });
      this.el.btnExportSvg.addEventListener('click', () => this.exportMapSvg());
      this.el.btnClearMap.addEventListener('click', () => this.resetLiveMap());
      this.el.btnRestartStory.addEventListener('click', () => this.restartCurrentStory());
      this.el.btnShowLauncher.addEventListener('click', () => this.el.storyFileInput.click());

      // Map zoom, pan, layout & arrange mode
      this.el.btnZoomIn.addEventListener('click', () => this.adjustZoom(1.2));
      this.el.btnZoomOut.addEventListener('click', () => this.adjustZoom(0.83));
      this.el.btnRecenter.addEventListener('click', () => this.recenterOnPlayer());
      if (this.el.btnFitMap) {
        this.el.btnFitMap.addEventListener('click', () => this.fitFloorInView());
      }
      if (this.el.btnAutoLayout) {
        this.el.btnAutoLayout.addEventListener('click', (e) => {
          if (!this.mapper) return;
          const unpinAll = e.shiftKey;
          this.mapper.layoutFloor(this.mapper.viewingFloor, { unpinAll, iterations: 160 });
          this.persistMap();
          this.renderLiveMap();
          this.fitFloorInView();
          this.appendSystemLog(
            unpinAll ? '✨ Re-laid out floor (unpinned all rooms).' : '✨ Auto-tidied floor layout (Shift+click to also unpin dragged rooms).',
            'info'
          );
        });
      }
      if (this.el.btnLayoutMode) {
        this.el.btnLayoutMode.addEventListener('click', () => {
          if (!this.mapper) return;
          const next = this.mapper.layoutMode === 'organic' ? 'grid' : 'organic';
          this.mapper.setLayoutMode(next);
          this.persistMap();
          this.syncLayoutButtons();
          this.renderLiveMap();
          this.fitFloorInView();
        });
      }
      if (this.el.btnEdgeLabels) {
        this.el.btnEdgeLabels.addEventListener('click', () => {
          this.showAllLabels = !this.showAllLabels;
          this.el.btnEdgeLabels.classList.toggle('active', this.showAllLabels);
          this.el.btnEdgeLabels.setAttribute('aria-pressed', String(this.showAllLabels));
          this.renderLiveMap();
        });
      }
      this.el.btnArrangeMode.addEventListener('click', () => {
        this.arrangeMode = !this.arrangeMode;
        this.el.btnArrangeMode.classList.toggle('active', this.arrangeMode);
        this.el.btnArrangeMode.setAttribute('aria-pressed', String(this.arrangeMode));
        this.el.mapViewport.classList.toggle('arrange-mode', this.arrangeMode);
        this.el.mapHintBar.textContent = this.arrangeMode
          ? 'Arrange Mode ON: Drag any room freely (pins it) · Double-click a pinned room to unpin'
          : 'Click room to fast-travel · Hover edge/room for exit details · Double-click for note · ✋ to drag';
        this.renderLiveMap();
      });

      this.el.mapViewport.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.adjustZoom(e.deltaY < 0 ? 1.12 : 0.89);
      }, { passive: false });

      this.el.mapViewport.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.map-controls')) return;
        const nodeEl = e.target.closest('.map-node');
        if (nodeEl && (this.arrangeMode || e.shiftKey)) {
          this.draggingNodeKey = nodeEl.dataset.key;
          this.el.mapViewport.setPointerCapture(e.pointerId);
          return;
        }
        if (nodeEl) return;
        this.cam.dragging = true;
        this.cam.startX = e.clientX;
        this.cam.startY = e.clientY;
        this.cam.origX = this.cam.x;
        this.cam.origY = this.cam.y;
        this.el.mapViewport.setPointerCapture(e.pointerId);
      });

      this.el.mapViewport.addEventListener('pointermove', (e) => {
        if (this.draggingNodeKey && this.mapper) {
          const pt = this.clientToMapCoords(e.clientX, e.clientY);
          this.mapper.moveNode(this.draggingNodeKey, pt.x / STEP_X, pt.y / STEP_Y);
          this.renderLiveMap();
          return;
        }
        if (!this.cam.dragging) return;
        this.cam.x = this.cam.origX + (e.clientX - this.cam.startX) / this.cam.zoom;
        this.cam.y = this.cam.origY + (e.clientY - this.cam.startY) / this.cam.zoom;
        this.applyCamera();
      });

      this.el.mapViewport.addEventListener('pointerup', () => {
        if (this.draggingNodeKey) {
          this.draggingNodeKey = null;
          this.persistMap();
        }
        this.cam.dragging = false;
      });

      // Room Note Modal
      this.el.btnNoteCancel.addEventListener('click', () => this.closeNoteModal());
      this.el.btnNoteSave.addEventListener('click', () => this.saveRoomNote());
      this.el.noteInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.saveRoomNote();
        if (e.key === 'Escape') this.closeNoteModal();
      });

      // About & GitHub Updater Modal
      this.el.btnAbout.addEventListener('click', () => this.openAboutModal());
      this.el.appVersionBadge.addEventListener('click', () => this.openAboutModal());
      this.el.btnAboutClose.addEventListener('click', () => this.closeAboutModal());
      this.el.aboutModal.addEventListener('click', (e) => {
        if (e.target === this.el.aboutModal) this.closeAboutModal();
      });
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (!this.el.saveDocsModal.classList.contains('hidden')) {
            this.el.saveDocsModal.classList.add('hidden');
          } else if (!this.el.aboutModal.classList.contains('hidden')) {
            this.closeAboutModal();
          } else if (this.voice && this.voice.speaking) {
            this.voice.stop();
          }
        }
      });

      // Save & Map Documentation Modal
      const closeSaveDocs = () => this.el.saveDocsModal.classList.add('hidden');
      this.el.btnSaveDocs.addEventListener('click', () => this.el.saveDocsModal.classList.remove('hidden'));
      this.el.btnSaveDocsClose.addEventListener('click', closeSaveDocs);
      this.el.btnSaveDocsOk.addEventListener('click', closeSaveDocs);
      this.el.saveDocsModal.addEventListener('click', (e) => {
        if (e.target === this.el.saveDocsModal) closeSaveDocs();
      });

      // Voice Narrator Controls
      this.el.btnVoiceToggle.addEventListener('click', () => {
        this.voice.barVisible = !this.voice.barVisible;
        this.voice.saveSettings();
        this.syncVoiceBarVisibility();
      });
      this.el.btnVoiceAuto.addEventListener('click', () => {
        this.voice.autoRead = !this.voice.autoRead;
        this.voice.saveSettings();
        this.syncVoiceAutoButton();
        if (!this.voice.autoRead && this.voice.speaking) {
          this.voice.stop();
        }
      });
      this.el.btnReadLast.addEventListener('click', () => {
        if (this.lastStoryEntryText) {
          this.voice.speak(this.lastStoryEntryText);
        }
      });
      // Prevent mousedown from clearing the highlighted text selection before click fires
      this.el.btnReadSelection.addEventListener('mousedown', (e) => e.preventDefault());
      this.el.btnReadSelection.addEventListener('click', () => {
        const liveSel = window.getSelection ? window.getSelection().toString().trim() : '';
        const text = liveSel || this.currentSelectionText;
        if (text) {
          this.voice.speak(text);
        }
      });
      this.el.btnVoiceStop.addEventListener('click', () => this.voice.stop());
      this.el.voiceSelect.addEventListener('change', () => {
        this.voice.voiceURI = this.el.voiceSelect.value;
        this.voice.saveSettings();
      });
      this.el.voiceRate.addEventListener('change', () => {
        this.voice.rate = parseFloat(this.el.voiceRate.value) || 1.0;
        this.voice.saveSettings();
      });
      document.addEventListener('selectionchange', () => this.updateSelectionState());
      window.addEventListener('beforeunload', () => this.voice.stop());
      this.el.btnCheckUpdates.addEventListener('click', () => this.checkForUpdates({ silent: false }));
      this.el.btnInstallZip.addEventListener('click', () => this.downloadLatestReleaseZip());
      this.el.btnInstallFolder.addEventListener('click', () => this.installLatestToFolder());
      this.el.btnCopyPsCmd.addEventListener('click', () => this.copyPsInstallCommand());
    }

    /* ---------- Story Loading ---------- */
    async loadStoryFile(file) {
      try {
        const buffer = await file.arrayBuffer();
        this.bootStoryBytes(new Uint8Array(buffer), file.name);
      } catch (err) {
        this.sound.error();
        this.appendSystemLog(`Failed to load "${file.name}": ${err.message}`, 'error');
      }
    }

    loadBuiltInDemo() {
      const bytes = window.buildDemoStoryZ3();
      this.bootStoryBytes(bytes, 'WhiteHouseCellar-Demo.z3');
    }

    downloadDemoZ3() {
      const bytes = window.buildDemoStoryZ3();
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      this.triggerBlobDownload(blob, 'WhiteHouseCellar-Demo.z3');
    }

    triggerBlobDownload(blob, fileName) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    bootStoryBytes(bytes, fileName) {
      this.cancelAutoWalk();
      this.voice.stop();
      this.storyFileName = fileName;
      this.lastOutputChunk = '';
      this.lastStoryEntryText = '';
      this.el.btnReadLast.disabled = true;
      this.pendingCommand = null;
      this.reportedScoreOverride = null;
      this.reportedScoreBase = null;
      this.reportedInventoryItems = [];
      this.openedIds.clear();
      this.immovableIds.clear();
      this.litIds.clear();
      this.revealedChildIds.clear();
      this.readIds.clear();
      this.wornIds.clear();
      this.unopenableIds.clear();

      try {
        this.vm = new window.ZMachine(bytes, {
          onOutput: (text) => this.handleVmOutput(text),
          onStatusUpdate: (info) => this.handleVmStatus(info),
          onSave: (snap) => this.handleVmSave(snap),
          onRestore: () => this.handleVmRestore(),
          onRestart: () => {
            this.reportedScoreOverride = null;
            this.reportedScoreBase = null;
            this.reportedInventoryItems = [];
            this.openedIds.clear();
            this.immovableIds.clear();
            this.litIds.clear();
            this.revealedChildIds.clear();
            this.readIds.clear();
            this.wornIds.clear();
            this.unopenableIds.clear();
            if (this.mapper) {
              this.mapper.reset();
              try { localStorage.removeItem(this._mapKey()); } catch (_) {}
            }
            this.cam.zoom = 1;
            this.appendSystemLog('Story restarted with a fresh map.', 'info');
          },
          onQuit: () => {
            this.appendSystemLog('Z-Machine session ended. Load another story or click Restart Story.', 'info');
          }
        });
      } catch (err) {
        this.sound.error();
        this.appendSystemLog(`Cannot boot "${fileName}": ${err.message}`, 'error');
        return;
      }

      const meta = this.vm.getMetadata();
      this.mapper = new window.AutoMapper(meta.signature);
      // Always start a brand-new game with a fresh map (saved maps are restored via Load / Restore)
      try { localStorage.removeItem(this._mapKey()); } catch (_) {}
      this.cam.zoom = 1;
      this.syncLayoutButtons();

      // Clear console and enable UI
      this.el.consoleLog.innerHTML = '';
      this.setControlsEnabled(true);
      this.el.storyVersionBadge.textContent = `Z-CODE v${meta.version}${meta.isBlorb ? ' · BLORB' : ''}`;
      this.el.storyMetaLabel.textContent = `${fileName} · Rel ${meta.release} · Serial ${meta.serial}`;
      this.el.commandInput.placeholder = 'Enter Zork command (north, look, open mailbox, take lamp, save)...';

      this.appendSystemLog(
        `Loaded "${fileName}" (Z-Machine v${meta.version}, Release ${meta.release}, Serial ${meta.serial}, ${(meta.fileSize / 1024).toFixed(1)} KB).`,
        'success'
      );

      // Run VM until first input prompt
      this.vm.run();
      this.observeAfterRun(null);
      this.recenterOnPlayer();
      this.el.commandInput.focus();
    }

    restartCurrentStory() {
      if (!this.vm) return;
      this.cancelAutoWalk();
      this.voice.stop();
      this.lastOutputChunk = '';
      this.lastStoryEntryText = '';
      this.el.btnReadLast.disabled = true;
      this.reportedScoreOverride = null;
      this.reportedScoreBase = null;
      this.reportedInventoryItems = [];
      this.openedIds.clear();
      this.immovableIds.clear();
      this.litIds.clear();
      this.revealedChildIds.clear();
      this.readIds.clear();
      this.wornIds.clear();
      this.unopenableIds.clear();
      if (this.mapper) {
        this.mapper.reset();
        try { localStorage.removeItem(this._mapKey()); } catch (_) {}
      }
      this.cam.zoom = 1;
      this.vm.initFromOriginal();
      this.el.consoleLog.innerHTML = '';
      this.appendSystemLog(`Restarted "${this.storyFileName}" with a fresh map.`, 'info');
      this.vm.run();
      this.observeAfterRun(null);
      this.recenterOnPlayer();
      this.el.commandInput.focus();
    }

    setControlsEnabled(enabled) {
      this.el.commandInput.disabled = !enabled;
      this.el.btnSendCmd.disabled = !enabled;
      this.el.btnQuickSave.disabled = !enabled;
      this.el.btnQuickRestore.disabled = !enabled;
      this.el.btnToolSave.disabled = !enabled;
      this.el.btnToolRestore.disabled = !enabled;
      this.el.btnExportSave.disabled = !enabled;
      this.el.btnImportSave.disabled = !enabled;
      this.el.btnExportSvg.disabled = !enabled;
      this.el.btnClearMap.disabled = !enabled;
      this.el.btnRestartStory.disabled = !enabled;
      this.el.btnCmdLook.disabled = !enabled;
      this.el.btnCmdInv.disabled = !enabled;
      this.el.btnAsciiMap.disabled = !enabled;
      document.querySelectorAll('.c-btn').forEach((b) => (b.disabled = !enabled));
    }

    resolveInventoryCommand() {
      if (this.vm && typeof this.vm.lookupDictionary === 'function') {
        if (this.vm.lookupDictionary('inventory') !== 0) return 'inventory';
        if (this.vm.lookupDictionary('invent') !== 0) return 'invent';
        if (this.vm.lookupDictionary('i') !== 0) return 'i';
      }
      return 'inventory';
    }

    /* ---------- Command Execution & VM Callbacks ---------- */
    sendCommand(rawCmd) {
      if (!this.vm || this.vm.halted) return;

      let cmd = rawCmd.trim();
      const lower = cmd.toLowerCase();

      // Local convenience commands intercepted cleanly
      if (lower === '.map' || lower === '/map') {
        this.printAsciiMap();
        return;
      }

      // Fall back to 'invent' / 'i' when a story file omits 'inventory' from its dictionary (e.g. hitchhik.z5 Rel 31)
      let echoCmd = cmd === '' ? '[Enter]' : cmd;
      if (lower === 'inventory' && typeof this.vm.lookupDictionary === 'function' && this.vm.lookupDictionary('inventory') === 0) {
        const fallback = this.resolveInventoryCommand();
        if (fallback !== 'inventory') {
          echoCmd = `${cmd} (→ ${fallback})`;
          cmd = fallback;
        }
      }

      this.appendCommandEcho(echoCmd);
      this.lastOutputChunk = '';
      this.pendingCommand = cmd;

      this.vm.submitInput(cmd);
      this.observeAfterRun(cmd);
      this.el.commandInput.focus();
    }

    handleVmOutput(text) {
      this.lastOutputChunk += text;
      // Strip trailing bare '>' prompt emitted by classic Infocom games right before sread
      const cleaned = text.replace(/\n?>\s*$/, '').replace(/^\n+/, '');
      if (!cleaned.trim()) return;

      const div = document.createElement('div');
      div.className = 'log-entry log-story';
      div.textContent = cleaned;
      this.el.consoleLog.appendChild(div);
      this.scrollLog();
    }

    handleVmStatus(info) {
      this.liveInfo = info;

      // Upper window for v4/v5/v8 split screens
      const nonEmptyUpper = (info.upperLines || []).some((l) => l.trim().length > 0);
      if (nonEmptyUpper) {
        this.el.upperWindow.textContent = info.upperLines.join('\n');
        this.el.upperWindow.classList.remove('hidden');
      } else {
        this.el.upperWindow.classList.add('hidden');
      }

      // Status bar metrics
      this.el.statusRoomName.textContent = info.locationName || 'Unknown';
      if (info.isTimeGame) {
        const h = info.score % 12 || 12;
        const ampm = info.score >= 12 ? 'PM' : 'AM';
        const m = String(info.moves).padStart(2, '0');
        this.el.metricScoreLabel.textContent = 'TIME';
        this.el.metricScore.textContent = `${h}:${m} ${ampm}`;
        this.el.metricMovesLabel.textContent = 'OBJ';
        this.el.metricMoves.textContent = `#${info.locationId}`;
      } else {
        let displayScore = info.score;
        if (this.vm && this.vm.version >= 4 && this.reportedScoreOverride !== null) {
          if (info.score !== this.reportedScoreBase) {
            this.reportedScoreOverride = null;
            this.reportedScoreBase = null;
          } else {
            displayScore = this.reportedScoreOverride;
          }
        }
        this.el.metricScoreLabel.textContent = 'SCORE';
        this.el.metricScore.textContent = String(displayScore);
        this.el.metricMovesLabel.textContent = 'MOVES';
        this.el.metricMoves.textContent = String(info.moves);
      }

      // Update placeholder if waiting for single keypress
      if (this.vm && this.vm.waitingFor && this.vm.waitingFor.kind === 'read_char') {
        this.el.commandInput.placeholder = 'Press Enter (or type a character) to continue...';
      } else if (this.vm && !this.vm.halted) {
        this.el.commandInput.placeholder = 'Enter command (n, s, e, w, look, take, open, examine, save)...';
      }
    }

    observeAfterRun(cmd) {
      if (!this.vm || !this.mapper) return;
      const info = this.vm.getLiveGameInfo();
      if (this.vm.version >= 4 && !info.isTimeGame && this.lastOutputChunk) {
        const m = this.lastOutputChunk.match(/\byour score (?:is|would be)\s+(-?\d+)(?:\s+(?:of|out of|\()|[.,!]|$)/i);
        if (m) {
          const parsedScore = parseInt(m[1], 10);
          if (!Number.isNaN(parsedScore) && parsedScore !== info.score) {
            this.reportedScoreOverride = parsedScore;
            this.reportedScoreBase = info.score;
          } else {
            this.reportedScoreOverride = null;
            this.reportedScoreBase = null;
          }
        }
      }
      this.learnFromTurn(cmd, this.lastOutputChunk, info);
      this.handleVmStatus(info);

      const res = this.mapper.observe(info, cmd, this.lastOutputChunk);
      if (this._justRestored) {
        this._justRestored = false;
        this.recenterOnPlayer();
      } else if (res && res.changed) {
        if (res.discovered) this.sound.discover();
        else this.sound.step();
        this.recenterOnPlayer();
      }

      this.persistMap();
      this.syncUI();

      // Track latest story output entry for Read Last & Auto-Read narration
      const cleanedChunk = (this.lastOutputChunk || '').replace(/\n?>\s*$/, '').trim();
      if (cleanedChunk) {
        this.lastStoryEntryText = cleanedChunk;
        if (this.el.btnReadLast) this.el.btnReadLast.disabled = !this.voice.supported;
        if (this.voice.autoRead && !this._suppressAutoRead) {
          this.voice.speak(cleanedChunk);
        }
      }
    }

    /** Learn object states (opened, revealed children, immovable, lit, read) from story text without spoiling hidden items */
    learnFromTurn(cmd, outputText, info) {
      const text = (outputText || '').toLowerCase();
      const lowerCmd = (cmd || '').trim().toLowerCase();
      const isDarkTitle = /^(darkness|pitch\s+black)$/i.test((info.locationName || '').trim());
      const isDarkText = /pitch\s+black|too\s+dark\s+to\s+see|eaten\s+by\s+a\s+grue/i.test(text);
      const allContainers = [...(info.roomObjects || []), ...(info.inventory || [])];
      const commonWords = new Set([
        'a', 'an', 'the', 'is', 'am', 'are', 'was', 'were', 'be', 'it', 'its', 'in', 'on', 'at', 'by', 'of', 'to',
        'for', 'and', 'or', 'but', 'not', 'no', 'you', 'your', 'me', 'my', 'he', 'him', 'his', 'she', 'her', 'we',
        'our', 'they', 'them', 'this', 'that', 'what', 'which', 'who', 'can', 'will', 'all', 'one', 'out', 'has',
        'had', 'have', 'see', 'way', 'get', 'put', 'say', 'use', 'too', 'now', 'new', 'old', 'how', 'may'
      ]);

      // Detect any child objects inside containers that were explicitly mentioned in visible output text
      // (skip marking devices or known unopenable objects as "opened" when their attached parts are described).
      const deviceRe = /\b(device|gadget|plotter|drive|circuit|board|computer|radio|scanner|sensor|meter|detector|beacon|transmitter|receiver|console|gun|rifle|blaster|engine|motor|generator|telephone|phone|watch|clock|camera|tool|wrench|screwdriver|pincer|awl|pliers|rasp|chipper)\b/i;
      if (!isDarkTitle && !isDarkText && text) {
        for (const parent of allContainers) {
          const isPartParent = parent.isActor || deviceRe.test(parent.name || '') || this.unopenableIds.has(parent.id);
          for (const child of parent.children || []) {
            const fullName = (child.name || '').trim().toLowerCase();
            const cmdName = (child.cmdName || '').trim().toLowerCase();
            let mentioned = false;
            if (fullName && fullName.length >= 3 && !commonWords.has(fullName)) {
              const escFull = fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              mentioned = new RegExp(`\\b${escFull}\\b`, 'i').test(text);
            }
            if (!mentioned && cmdName && cmdName.length >= 3 && !commonWords.has(cmdName)) {
              const escCmd = cmdName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              mentioned = new RegExp(`\\b${escCmd}\\b`, 'i').test(text);
            }
            if (mentioned) {
              this.revealedChildIds.add(child.id);
              if (!isPartParent) {
                this.openedIds.add(parent.id);
              }
            }
          }
        }
      }

      if (!lowerCmd) return;

      if (/^(i|inv|invent|inventory)$/.test(lowerCmd)) {
        this.reportedInventoryItems = this.parseReportedInventory(outputText, info.inventory || []);
        for (const item of info.inventory || []) {
          const esc = (item.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (esc && new RegExp(`${esc}\\s*\\(being worn\\)`, 'i').test(text)) {
            this.wornIds.add(item.id);
          } else {
            this.wornIds.delete(item.id);
          }
        }
        return;
      }

      // Prune stale non-negated reported inventory items when story text confirms they are gone
      if (this.reportedInventoryItems.length > 0 && text) {
        this.reportedInventoryItems = this.reportedInventoryItems.filter((rep) => {
          if (rep.isNegated) return true;
          const noun = (rep.examCmd ? rep.examCmd.replace(/^examine\s+/i, '') : '') || '';
          const cleanLabel = (rep.label || '').replace(/^(a|an|the)\s+/i, '').replace(/[.!,;:]+$/g, '').trim();
          const key = (noun || cleanLabel).toLowerCase();
          if (!key || key.length < 3 || commonWords.has(key)) return true;
          const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const goneRe = new RegExp(
            `\\b(?:${esc}\\s+(?:goes|is gone|disappears|vanishes|fades|wears off|leaves)|(?:can't|cannot)\\s+(?:see|feel|find)\\s+(?:any|a|the)\\s+${esc}\\b|(?:don't|do not|no longer)\\s+have\\s+(?:any|a|the)?\\s*${esc}\\b)`,
            'i'
          );
          return !goneRe.test(text);
        });
      }

      const findMentionedObj = () => {
        const flat = [
          ...(info.roomObjects || []),
          ...(info.inventory || []),
          ...(info.roomObjects || []).flatMap((o) => o.children || []),
          ...(info.inventory || []).flatMap((o) => o.children || [])
        ];
        return (
          flat.find((o) => lowerCmd.includes(o.cmdName.toLowerCase()) || lowerCmd.includes(o.name.toLowerCase())) ||
          flat.find((o) => text.includes(`(${o.name.toLowerCase()})`) || text.includes(`wearing ${o.name.toLowerCase()}`))
        );
      };

      const matched = findMentionedObj();
      if (!matched) return;

      if (/^(take|get)\b/.test(lowerCmd)) {
        if (/anchored|fixed in place|too heavy|hardly portable|can't take|cannot take|can't move|wouldn't|not portable|silly|not bloody likely|what a concept|can't be serious|you are in it|you're in it|absurd|ridiculous|impossible|not important|leave it alone/.test(text)) {
          this.immovableIds.add(matched.id);
        }
      } else if (/^open\b/.test(lowerCmd)) {
        if (/already\s+open\b/.test(text)) {
          this.openedIds.add(matched.id);
        } else if (/(?:already|still)\s+closed\b/.test(text)) {
          this.openedIds.delete(matched.id);
        } else if (/\b(?:impossible|not openable|can't be opened|cannot be opened|doesn't open|don't know how to open|nothing to open)\b/.test(text)) {
          this.openedIds.delete(matched.id);
          this.unopenableIds.add(matched.id);
        } else if (!/locked|boarded|won't|can't|cannot|couldn't|unable|hard to|unless you|not wearing|aren't wearing|need to|must be|have to|must tell me how|difficult|impossible|doesn't|don't|too dark|nothing/.test(text)) {
          this.openedIds.add(matched.id);
        }
      } else if (/^close\b/.test(lowerCmd)) {
        if (/(?:already|still)\s+closed\b/.test(text)) {
          this.openedIds.delete(matched.id);
        } else if (/\bclosed\b/.test(text) && !/hard to|unless you|not wearing|aren't wearing|can't|cannot|couldn't|won't|unable|too dark/.test(text)) {
          this.openedIds.delete(matched.id);
        }
      } else if (/^(light|turn on)\b/.test(lowerCmd)) {
        if (/now on|glow|lit|illuminat|burning|bright/.test(text)) {
          this.litIds.add(matched.id);
        }
      } else if (/^(extinguish|turn off|douse)\b/.test(lowerCmd)) {
        if (/now off|extinguish|dark|out/.test(text)) {
          this.litIds.delete(matched.id);
        }
      } else if (/^(wear|put on|don)\b/.test(lowerCmd)) {
        if (/now wearing|already wearing|put .* on/.test(text) && !/can't|cannot|won't|couldn't|too dark/.test(text)) {
          this.wornIds.add(matched.id);
        }
      } else if (/^(remove|take off|doff)\b/.test(lowerCmd)) {
        if (/take .* off|removed|no longer wearing|aren't wearing|not wearing/.test(text) && !/can't|cannot|won't|couldn't|too dark/.test(text)) {
          this.wornIds.delete(matched.id);
        }
      } else if (/^drop\b/.test(lowerCmd)) {
        if (/\bdropped\b/.test(text)) {
          this.wornIds.delete(matched.id);
        }
      } else if (/^read\b/.test(lowerCmd)) {
        this.readIds.add(matched.id);
      }
    }

    /** Classify an object into Item, Container, Door, Character, or Scenery */
    classifyObject(obj) {
      const n = (obj.name || '').toLowerCase();
      const isImmovable = this.immovableIds.has(obj.id);
      const isUnopenable = this.unopenableIds.has(obj.id);
      const isDevice = /\b(device|gadget|plotter|drive|circuit|board|computer|radio|scanner|sensor|meter|detector|beacon|transmitter|receiver|console|gun|rifle|blaster|engine|motor|generator|telephone|phone|watch|clock|camera|tool|wrench|screwdriver|pincer|awl|pliers|rasp|chipper)\b/.test(n);
      if (/\b(door|window|gate|grate|grating|hatch|trap\s*door)\b/.test(n)) {
        return { kind: 'door', badge: 'Door', icon: '🚪', order: 3 };
      }
      const nNoPoss = n.replace(/\b[a-z]+'s\b/g, '').trim();
      if (
        obj.isActor ||
        /\b(troll|thief|cyclops|guard|bat|ghost|spirits|gnome|wizard|dragon|monster|man|woman|robot|sailor|skeleton|mr|mrs|ms|dr|prof|capt|captain|sir|lady|lord|king|queen|president|driver|officer|policeman|bartender|waiter|clerk|pilot)\b/.test(nNoPoss)
      ) {
        return { kind: 'npc', badge: 'Character', icon: '👤', order: 2 };
      }
      if (
        !isUnopenable &&
        (/\b(mailbox|trophy\s*case|case|cabinet|drawer|safe|desk|coffin|basket|fridge|refrigerator|locker|sack|bag|bottle|box|chest|egg|buoy|trunk|pouch|jar|crate|urn|satchel|backpack|handbag|purse|wallet)\b/.test(n) ||
          (obj.hasChildren && !isDevice))
      ) {
        return { kind: 'container', badge: 'Container', icon: '📦', order: 2 };
      }
      if (
        isImmovable ||
        obj.isTakeable === false ||
        (obj.isLocalGlobal && obj.isTakeable !== true) ||
        /\b(rug|carpet|mat|doormat|leaves|curtain|curtains|drapes|blinds|shade|shades|lid|sign|plaque|engraving|inscription|graffiti|notice|label|prayer|poster|button|switch|knob|lever|handle|bolt|valve|wheel|dial|tree|oak|pine|house|forest|river|dam|chimney|fireplace|stair|stairs|staircase|ladder|table|altar|pedestal|machine|panel|wall|chasm|bridge|statue|mirror|pool|well|slide|railing|tracks|fountain|ground|floor|sky|ceiling|boards|boarded|bodies|rubble|debris|stream|lake|reservoir|rainbow|cliff|ledge|canyon|bed|chair|sofa|couch|bench|stool|counter|shelf|bookcase|closet|wardrobe|washbasin|basin|sink|bathtub|shower|toilet|telephone|phone|wallpaper|name)\b/.test(n)
      ) {
        return { kind: 'fixture', badge: 'Fixture', icon: '🔹', order: 4 };
      }
      return { kind: 'item', badge: 'Item', icon: '✨', order: 1 };
    }

    /** Choose smart, context-appropriate Zork/Infocom actions for any object */
    getSmartActionsForObject(obj, context) {
      const target = obj.cmdName || obj.name;
      const n = (obj.name || '').toLowerCase();
      const isOpened = this.openedIds.has(obj.id);
      const isImmovable = this.immovableIds.has(obj.id);
      const isUnopenable = this.unopenableIds.has(obj.id);
      const isLit = this.litIds.has(obj.id);
      const hasTurnOn = this.vm && this.vm.lookupDictionary('turn') !== 0 && this.vm.lookupDictionary('on') !== 0;

      const isDevice = /\b(device|gadget|plotter|drive|circuit|board|computer|radio|scanner|sensor|meter|detector|beacon|transmitter|receiver|console|gun|rifle|blaster|engine|motor|generator|telephone|phone|watch|clock|camera|tool|wrench|screwdriver|pincer|awl|pliers|rasp|chipper)\b/.test(n);
      const isDoor = /\b(door|window|gate|grate|grating|hatch|trap\s*door)\b/.test(n);
      const isOpenableFixture = /\b(curtain|curtains|drapes|blinds|shade|shades|lid)\b/.test(n);
      const isMoveableCover = /\b(rug|carpet|mat|doormat|leaves)\b/.test(n);
      const isFixedContainer = /\b(mailbox|trophy\s*case|case|cabinet|drawer|safe|desk|altar|pedestal|coffin|basket|machine|panel|control|fridge|refrigerator|locker)\b/.test(n);
      const isPortableContainer = /\b(sack|bag|bottle|box|chest|egg|buoy|trunk|pouch|jar|crate|urn|gown|robe|satchel|backpack|handbag|purse|wallet)\b/.test(n);
      const isFixedReadable = /\b(sign|plaque|engraving|inscription|graffiti|notice|label|prayer|poster)\b/.test(n);
      const isReadable = /\b(leaflet|book|guide|manual|note|letter|mail|paper|scroll|newspaper|map|matchbook|pamphlet|diary|journal|booklet|tube)\b/.test(n);
      const isLight = /\b(lantern|lamp|torch|candle|candles|flashlight|matches|matchbook)\b/.test(n);
      const isButton = /\b(button|switch|keycap|knob)\b/.test(n);
      const isLever = /\b(lever|handle|cord|rope\s*pull|chain)\b/.test(n);
      const isBolt = /\b(bolt|valve|wheel|dial)\b/.test(n);
      const isTree = /\b(tree|oak|pine|branch)\b/.test(n);
      const nNoPoss = n.replace(/\b[a-z]+'s\b/g, '').trim();
      const isNpc = Boolean(obj.isActor) || /\b(troll|thief|cyclops|guard|bat|ghost|spirits|gnome|wizard|dragon|monster|man|woman|robot|sailor|skeleton|mr|mrs|ms|dr|prof|capt|captain|sir|lady|lord|king|queen|president|driver|officer|policeman|bartender|waiter|clerk|pilot)\b/.test(nNoPoss);
      const hasEatVerb = !this.vm || this.vm.lookupDictionary('eat') !== 0;
      const hasDrinkVerb = !this.vm || this.vm.lookupDictionary('drink') !== 0;
      const isEdible = hasEatVerb && /\b(lunch|garlic|food|sandwich|bread|apple|cake|clove|peanut|peanuts|nut|nuts|cheese|cracker|crackers|cookie|cookies|biscuit|biscuits|candy|chocolate|meat|steak|fruit|banana|orange|pear|berry|berries|mushroom|pill|pills|tablet|tablets|analgesic|aspirin|ration|rations|meal|snack|snacks|pie|muffin|roll|soup|stew|salad|cereal|gum|mint|mints|loaf|jerky|ham|bacon|pretzel|pretzels|chips|crisps|scone|pastry)\b/.test(n);
      const isDrinkable = hasDrinkVerb && !/\bno\s+tea\b/.test(n) && /\b(water|potion|wine|ale|elixir|beer|pint|pints|bitter|tea|coffee|milk|juice|soda|cola|whiskey|whisky|rum|gin|brandy|gargle|blaster|drink|beverage|broth|cider|mead|nectar)\b/.test(n);
      const hasWearVerb = this.vm && this.vm.lookupDictionary('wear') !== 0;
      const hasRemoveVerb = this.vm && this.vm.lookupDictionary('remove') !== 0;
      const isWearable = hasWearVerb && /\b(gown|robe|coat|jacket|shirt|pants|trousers|cloak|cape|hat|helmet|boots|shoes|gloves|ring|scarf|suit|armor|armour|tunic|dress|vest|apron|belt|glasses|goggles|mask|watch|necklace|amulet)\b/.test(n);
      const isWorn = this.wornIds.has(obj.id);
      const isFixedScenery = /\b(house|forest|river|dam|chimney|fireplace|stair|stairs|staircase|ladder|table|wall|chasm|bridge|statue|mirror|pool|well|slide|railing|tracks|fountain|ground|floor|sky|ceiling|boards|boarded|skeleton|bodies|rubble|debris|river|stream|lake|reservoir|rainbow|cliff|ledge|canyon|bed|chair|sofa|couch|bench|stool|counter|shelf|bookcase|closet|wardrobe|washbasin|basin|sink|bathtub|shower|toilet|telephone|phone|wallpaper|name)\b/.test(n);

      const actions = [];

      if (context === 'inventory') {
        if (isLight) {
          if (isLit) {
            actions.push({
              label: 'Turn Off',
              cmd: hasTurnOn ? `turn off ${target}` : `off ${target}`,
              icon: '🌑',
              primary: true
            });
          } else {
            actions.push({
              label: hasTurnOn ? 'Turn On' : 'Light',
              cmd: hasTurnOn ? `turn on ${target}` : `light ${target}`,
              icon: '🔦',
              primary: true
            });
          }
        }
        if (isWearable && !isWorn) {
          actions.push({ label: 'Wear', cmd: `wear ${target}`, icon: '👕', primary: true });
        }
        if (isReadable) {
          actions.push({ label: 'Read', cmd: `read ${target}`, icon: '📖', primary: !this.readIds.has(obj.id) });
        }
        if (!isUnopenable && (isPortableContainer || (obj.hasChildren && !isDevice))) {
          actions.push(
            isOpened
              ? { label: 'Close', cmd: `close ${target}`, icon: '📪' }
              : { label: 'Open', cmd: `open ${target}`, icon: '📦', primary: !isWearable || isWorn }
          );
        }
        if (isWearable && isWorn && hasRemoveVerb) {
          actions.push({ label: 'Remove', cmd: `remove ${target}`, icon: '👕' });
        }
        if (isEdible) actions.push({ label: 'Eat', cmd: `eat ${target}`, icon: '🍽️', primary: true });
        if (isDrinkable) actions.push({ label: 'Drink', cmd: `drink ${target}`, icon: '💧', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        actions.push({ label: 'Drop', cmd: `drop ${target}`, icon: '⬇' });
        return actions;
      }

      // Context === 'room'
      if (isDoor) {
        if (isOpened) {
          actions.push({ label: 'Enter', cmd: `in`, icon: '🚪', primary: true });
          actions.push({ label: 'Close', cmd: `close ${target}`, icon: '🔒' });
        } else {
          actions.push({ label: 'Open', cmd: `open ${target}`, icon: '🚪', primary: true });
        }
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isOpenableFixture) {
        if (isOpened) {
          actions.push({ label: 'Close', cmd: `close ${target}`, icon: '🪟' });
          actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁', primary: true });
        } else {
          actions.push({ label: 'Open', cmd: `open ${target}`, icon: '🪟', primary: true });
          actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        }
        return actions;
      }

      if (isFixedContainer) {
        if (isOpened) {
          actions.push({ label: 'Look In', cmd: `look in ${target}`, icon: '🔎', primary: true });
          actions.push({ label: 'Close', cmd: `close ${target}`, icon: '📪' });
        } else {
          actions.push({ label: 'Open', cmd: `open ${target}`, icon: '📬', primary: true });
        }
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isMoveableCover) {
        actions.push({ label: 'Move', cmd: `move ${target}`, icon: '👐', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isFixedReadable) {
        actions.push({ label: 'Read', cmd: `read ${target}`, icon: '📖', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isButton) {
        actions.push({ label: 'Push', cmd: `push ${target}`, icon: '🔘', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isLever) {
        actions.push({ label: 'Pull', cmd: `pull ${target}`, icon: '🎚️', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isBolt) {
        actions.push({ label: 'Turn', cmd: `turn ${target}`, icon: '🔧', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isTree) {
        actions.push({ label: 'Climb', cmd: `climb ${target}`, icon: '🌲', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      if (isNpc) {
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁', primary: true });
        const hasWeapon = ((this.liveInfo && this.liveInfo.inventory) || []).some((i) => /\b(sword|knife|axe|blade)\b/i.test(i.name));
        if (hasWeapon) {
          actions.push({ label: 'Attack', cmd: `attack ${target}`, icon: '⚔️' });
        }
        return actions;
      }

      if (isFixedScenery || isImmovable) {
        const canOpenScenery = obj.hasChildren && !isDevice && !isUnopenable && !isOpened;
        if (canOpenScenery) {
          actions.push({ label: 'Open', cmd: `open ${target}`, icon: '📦', primary: true });
        }
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁', primary: !canOpenScenery });
        return actions;
      }

      // If an unknown object has children inside it, prefer Open if not yet opened (unless it's a device/unopenable)
      if (obj.hasChildren && !isDevice && !isUnopenable && !isPortableContainer && !isOpened) {
        actions.push({ label: 'Open', cmd: `open ${target}`, icon: '📦', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
        return actions;
      }

      // If the story's own TAKEBIT says this object isn't portable (or it's a shared LOCAL-GLOBAL), default to Exam instead of Take
      if ((obj.isTakeable === false || (obj.isLocalGlobal && obj.isTakeable !== true)) && !isPortableContainer) {
        if (isReadable) actions.push({ label: 'Read', cmd: `read ${target}`, icon: '📖', primary: true });
        actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁', primary: !isReadable });
        return actions;
      }

      // Takeable item (portable container, readable, treasure, gear, light, device)
      actions.push({ label: 'Take', cmd: `take ${target}`, icon: '✋', primary: true });
      if (isReadable) actions.push({ label: 'Read', cmd: `read ${target}`, icon: '📖' });
      if (isPortableContainer && !isOpened && !isUnopenable) actions.push({ label: 'Open', cmd: `open ${target}`, icon: '📦' });
      actions.push({ label: 'Exam', cmd: `examine ${target}`, icon: '👁' });
      return actions;
    }

    isCurrentRoomDark() {
      const node = this.mapper ? this.mapper.getCurrentNode() : null;
      if (node && node.isDark) return true;
      const locName = (this.liveInfo && this.liveInfo.locationName) || '';
      return /^(darkness|pitch\s+black)$/i.test(locName.trim());
    }

    /** Flatten revealed items inside open carried inventory containers */
    getRevealedInventoryChildren() {
      if (this.isCurrentRoomDark()) return [];
      const out = [];
      for (const item of (this.liveInfo && this.liveInfo.inventory) || []) {
        if (!this.openedIds.has(item.id)) continue;
        for (const child of item.children || []) {
          if (this.revealedChildIds.has(child.id)) {
            out.push({ obj: child, containerName: item.name });
          }
        }
      }
      return out;
    }

    /** Flatten visible room objects + revealed items inside open containers (hidden when pitch black) */
    getVisibleRoomEntries() {
      if (this.isCurrentRoomDark()) return [];
      const out = [];
      for (const obj of (this.liveInfo && this.liveInfo.roomObjects) || []) {
        out.push({ obj, containerName: null });
        if (!this.openedIds.has(obj.id)) continue;
        for (const child of obj.children || []) {
          if (this.revealedChildIds.has(child.id)) {
            out.push({ obj: child, containerName: obj.name });
          }
        }
      }
      return out;
    }

    /* ---------- Sync UI (Map, Compass, Inventory, Room Objects, Quick Chips) ---------- */
    syncUI() {
      if (!this.mapper || !this.liveInfo) return;
      const count = Object.keys(this.mapper.nodes).length;
      this.el.metricMapped.textContent = String(count);

      this.renderLiveMap();
      this.renderCompassHighlights();
      this.renderInventoryHud();
      this.renderRoomObjectsHud();
      this.renderQuickActions();
    }

    renderQuickActions() {
      const wrap = this.el.quickActions;
      wrap.innerHTML = '';
      if (!this.vm || !this.mapper) return;

      const addedCmds = new Set();
      const pushChip = (cmd, cls, label) => {
        const key = cmd.toLowerCase();
        if (addedCmds.has(key)) return;
        addedCmds.add(key);
        this._addChip(cmd, cls, label);
      };

      const node = this.mapper.getCurrentNode();
      if (node) {
        for (const cmd of Object.keys(node.exits)) {
          const target = this.mapper.nodes[node.exits[cmd]];
          const lbl = target ? `${cmd.toUpperCase()} → ${this.shortLabel(target.name, 12)}` : cmd.toUpperCase();
          pushChip(cmd, 'exit-chip', lbl);
        }
      }

      // Prioritize revealed items inside open inventory/room containers (e.g. "take analgesic" after "open gown",
      // "take leaflet" after "open mailbox"), then sort visible room entries so takeable items appear before doors and fixtures.
      const invRevealed = this.getRevealedInventoryChildren();
      const entries = this.getVisibleRoomEntries();
      const byOrder = (a, b) => this.classifyObject(a.obj).order - this.classifyObject(b.obj).order;
      const revealedFirst = [
        ...invRevealed.sort(byOrder),
        ...entries.filter((e) => e.containerName !== null).sort(byOrder),
        ...entries.filter((e) => e.containerName === null).sort(byOrder)
      ];

      let objChipCount = 0;
      for (const { obj } of revealedFirst) {
        if (objChipCount >= 5) break;
        const smart = this.getSmartActionsForObject(obj, 'room');
        const primary = smart.find((a) => a.primary) || smart[0];
        if (primary) {
          pushChip(primary.cmd, 'obj-chip', `${primary.icon} ${primary.cmd}`);
          objChipCount++;
        }
      }

      // Smart inventory hints: unread readable item, or unlit light source in a dark room!
      const isDark = node && node.isDark;
      for (const item of (this.liveInfo && this.liveInfo.inventory) || []) {
        const smart = this.getSmartActionsForObject(item, 'inventory');
        const top = smart[0];
        if (!top) continue;
        if (isDark && top.icon === '🔦') {
          pushChip(top.cmd, 'obj-chip', `${top.icon} ${top.cmd}`);
        } else if (top.icon === '📖' && !this.readIds.has(item.id)) {
          pushChip(top.cmd, 'obj-chip', `${top.icon} ${top.cmd}`);
        }
      }

      pushChip('look', '', 'look');
      const invCmd = this.resolveInventoryCommand();
      pushChip(invCmd, '', invCmd);
    }

    _addChip(cmd, cls, label) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip ${cls}`.trim();
      btn.textContent = label;
      btn.addEventListener('click', () => this.sendCommand(cmd));
      this.el.quickActions.appendChild(btn);
    }

    renderCompassHighlights() {
      const node = this.mapper ? this.mapper.getCurrentNode() : null;
      const exits = node ? node.exits || {} : {};
      const blocked = node ? node.blockedExits || {} : {};
      document.querySelectorAll('.c-btn[data-dir]').forEach((btn) => {
        const dir = btn.dataset.dir;
        const targetKey = exits[dir];
        const target = targetKey && this.mapper ? this.mapper.nodes[targetKey] : null;
        const isBlocked = !target && Boolean(blocked[dir]);

        btn.classList.toggle('known-exit', Boolean(target));
        btn.classList.toggle('blocked-exit', isBlocked);

        const baseDir = dir.toUpperCase();
        if (target) {
          btn.title = `${baseDir} → ${target.name}${target.z !== node.z ? ` (L${target.z >= 0 ? '+' + target.z : target.z})` : ''}`;
        } else if (isBlocked) {
          btn.title = `${baseDir} (blocked here)`;
        } else {
          btn.title = `Go ${baseDir}`;
        }
      });
    }

    /**
     * Parse inventory command output for extra status/gag items that a story prints
     * without storing them as children of the player object (e.g. HHGG's "a splitting headache" / "no tea").
     */
    parseReportedInventory(outputText, liveInv) {
      const rawLines = String(outputText || '').replace(/\r/g, '').split('\n');
      const normalize = (s) =>
        String(s || '')
          .replace(/\s*\([^)]*\)\s*/g, ' ')
          .replace(/[.!,;:]+$/g, '')
          .replace(/^(a|an|the)\s+/i, '')
          .trim()
          .toLowerCase();

      const liveNames = new Set((liveInv || []).map((o) => normalize(o.name)));
      const reported = [];
      let inList = false;
      let baseIndent = null;

      for (const rawLine of rawLines) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed === '>') {
          if (inList && reported.length > 0 && !trimmed) break;
          continue;
        }
        if (/^(?:you\s+(?:are\s+(?:carrying|holding)|have)|inventory)\s*:?\s*$/i.test(trimmed)) {
          inList = true;
          baseIndent = null;
          continue;
        }
        if (!inList) continue;
        if (/^(?:you\s+(?:are\s+(?:carrying|holding)|have)\s+nothing|nothing|empty[- ]handed)\.?$/i.test(trimmed)) {
          break;
        }
        if (/\bcontains?:$/i.test(trimmed)) {
          continue;
        }

        const indent = rawLine.length - rawLine.trimStart().length;
        if (baseIndent === null) baseIndent = indent;
        if (indent > baseIndent) continue; // skip nested container contents

        const norm = normalize(trimmed);
        if (!norm || liveNames.has(norm)) continue;

        const isNegated = /^no\s+/i.test(trimmed);
        let examCmd = null;
        if (!isNegated && this.vm && typeof this.vm.getParsableName === 'function') {
          const parsed = this.vm.getParsableName(trimmed.replace(/\([^)]*\)/g, ''), false);
          if (parsed && this.vm.lookupDictionary(parsed) !== 0) {
            examCmd = `examine ${parsed}`;
          }
        }
        reported.push({ label: trimmed, isNegated, examCmd });
      }
      return reported;
    }

    renderInventoryHud() {
      const inv = (this.liveInfo && this.liveInfo.inventory) || [];
      const invRevealed = this.getRevealedInventoryChildren();
      const reported = this.reportedInventoryItems || [];
      const total = inv.length + invRevealed.length + reported.length;
      this.el.invCount.textContent = String(total);
      this.el.inventoryList.innerHTML = '';

      if (total === 0) {
        this.el.inventoryList.innerHTML =
          '<div class="empty-state">No carried items detected in Z-Machine memory yet. Type <code>i</code> to confirm.</div>';
        return;
      }

      for (const item of inv) {
        const actions = this.getSmartActionsForObject(item, 'inventory').slice(0, 4);
        const row = document.createElement('div');
        row.className = 'obj-row';
        const btnsHtml = actions
          .map(
            (a, idx) =>
              `<button type="button" class="obj-action-btn ${a.primary ? 'primary-act' : ''}" data-idx="${idx}" title="${this.esc(a.cmd)}">${this.esc(a.label)}</button>`
          )
          .join('');
        row.innerHTML = `
          <span class="obj-name">${this.esc(item.name)}</span>
          <div class="obj-actions">${btnsHtml}</div>
        `;
        row.querySelectorAll('.obj-action-btn').forEach((btn) => {
          const act = actions[Number(btn.dataset.idx)];
          btn.addEventListener('click', () => this.sendCommand(act.cmd));
        });
        this.el.inventoryList.appendChild(row);

        // Show revealed items inside open carried containers (e.g. analgesic, fluff, thing inside your gown)
        if (!this.isCurrentRoomDark() && this.openedIds.has(item.id)) {
          for (const child of item.children || []) {
            if (!this.revealedChildIds.has(child.id)) continue;
            const cActions = this.getSmartActionsForObject(child, 'room').slice(0, 3);
            const cRow = document.createElement('div');
            cRow.className = 'obj-row';
            const cBtnsHtml = cActions
              .map(
                (a, idx) =>
                  `<button type="button" class="obj-action-btn ${a.primary ? 'primary-act' : ''}" data-idx="${idx}" title="${this.esc(a.cmd)}">${this.esc(a.label)}</button>`
              )
              .join('');
            cRow.innerHTML = `
              <span class="obj-name">${this.esc(child.name)} <span class="obj-subtag">in ${this.esc(item.name)}</span></span>
              <div class="obj-actions">${cBtnsHtml}</div>
            `;
            cRow.querySelectorAll('.obj-action-btn').forEach((btn) => {
              const act = cActions[Number(btn.dataset.idx)];
              btn.addEventListener('click', () => this.sendCommand(act.cmd));
            });
            this.el.inventoryList.appendChild(cRow);
          }
        }
      }

      for (const rep of reported) {
        const row = document.createElement('div');
        row.className = 'obj-row';
        const actionHtml = rep.examCmd
          ? `<div class="obj-actions"><button type="button" class="obj-action-btn" title="${this.esc(rep.examCmd)}">Exam</button></div>`
          : '';
        row.innerHTML = `
          <div class="obj-title-wrap">
            <span class="obj-name">${this.esc(rep.label)}</span>
            <span class="obj-kind-badge">Reported</span>
          </div>
          ${actionHtml}
        `;
        if (rep.examCmd) {
          const btn = row.querySelector('.obj-action-btn');
          if (btn) btn.addEventListener('click', () => this.sendCommand(rep.examCmd));
        }
        this.el.inventoryList.appendChild(row);
      }
    }

    renderRoomObjectsHud() {
      const entries = this.getVisibleRoomEntries();
      this.el.roomObjCount.textContent = String(entries.length);
      this.el.roomObjectsList.innerHTML = '';

      if (entries.length === 0) {
        this.el.roomObjectsList.innerHTML = this.isCurrentRoomDark()
          ? '<div class="empty-state">It is too dark to see what is here.</div>'
          : '<div class="empty-state">No notable items, containers, or fixtures detected here.</div>';
        return;
      }

      // Sort cleanly: Items -> Containers/Characters -> Doors -> Fixtures
      const sorted = entries
        .map((e) => ({ ...e, meta: this.classifyObject(e.obj) }))
        .sort((a, b) => a.meta.order - b.meta.order);

      for (const { obj, containerName, meta } of sorted) {
        const actions = this.getSmartActionsForObject(obj, 'room').slice(0, 3);
        const row = document.createElement('div');
        row.className = 'obj-row';
        const btnsHtml = actions
          .map(
            (a, idx) =>
              `<button type="button" class="obj-action-btn ${a.primary ? 'primary-act' : ''}" data-idx="${idx}" title="${this.esc(a.cmd)}">${this.esc(a.label)}</button>`
          )
          .join('');
        const subTag = containerName ? ` <span class="obj-subtag">in ${this.esc(containerName)}</span>` : '';
        row.innerHTML = `
          <div class="obj-title-wrap">
            <span class="obj-kind-icon" aria-hidden="true">${meta.icon}</span>
            <span class="obj-name">${this.esc(obj.name)}${subTag}</span>
            <span class="obj-kind-badge kind-${meta.kind}">${meta.badge}</span>
          </div>
          <div class="obj-actions">${btnsHtml}</div>
        `;
        row.querySelectorAll('.obj-action-btn').forEach((btn) => {
          const act = actions[Number(btn.dataset.idx)];
          btn.addEventListener('click', () => this.sendCommand(act.cmd));
        });
        this.el.roomObjectsList.appendChild(row);
      }
    }

    syncLayoutButtons() {
      if (!this.mapper) return;
      const isGrid = this.mapper.layoutMode === 'grid';
      if (this.el.btnLayoutMode) {
        this.el.btnLayoutMode.textContent = isGrid ? '⊞' : '◈';
        this.el.btnLayoutMode.title = isGrid
          ? 'Layout Mode: Grid (click to switch to Organic Non-Grid)'
          : 'Layout Mode: Organic Non-Grid (click to switch to Grid)';
        this.el.btnLayoutMode.classList.toggle('active', !isGrid);
      }
      if (this.el.mapModeBadge) {
        this.el.mapModeBadge.textContent = isGrid ? 'GRID' : 'NON-GRID';
      }
    }

    /* ---------- Live SVG Auto-Map Renderer ---------- */
    renderLiveMap() {
      if (!this.mapper) return;
      this.syncLayoutButtons();

      const curNode = this.mapper.getCurrentNode();
      const floors = this.mapper.getFloors();
      const viewingFloor = this.mapper.viewingFloor;

      // Render dynamic floor tabs
      this.el.floorTabs.innerHTML = '';
      for (const fl of floors) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `floor-tab ${fl === viewingFloor ? 'active' : ''} ${curNode && curNode.z === fl ? 'has-player' : ''}`;
        btn.textContent = fl > 0 ? `L+${fl}` : `L${fl}`;
        btn.title = `View Level ${fl}`;
        btn.addEventListener('click', () => {
          this.mapper.viewingFloor = fl;
          this.renderLiveMap();
          this.fitFloorInView();
        });
        this.el.floorTabs.appendChild(btn);
      }

      this.el.mapEdges.innerHTML = '';
      this.el.mapNodes.innerHTML = '';
      this.el.mapPlayer.innerHTML = '';

      const floorNodes = Object.values(this.mapper.nodes).filter((n) => n.z === viewingFloor);
      if (floorNodes.length === 0) return;

      const dupNames = this.mapper.getDuplicateNames();
      const { sameFloor, crossFloor } = this.mapper.getEdgeAnalysis(viewingFloor);
      const shortCmd = window.shortCommandLabel || ((c) => String(c || '').toUpperCase());

      // Precompute box coordinates for obstacle-aware Bézier curve routing
      const boxes = floorNodes.map((n) => ({
        key: n.key,
        cx: n.x * STEP_X,
        cy: n.y * STEP_Y
      }));
      const boxByKey = new Map(boxes.map((b) => [b.key, b]));

      // Track used compass ports per room so we can render crisp Trizbort-style port dots
      const portPips = new Map(); // nodeKey -> Map<dir, kind>
      const recordPip = (nodeKey, dir, kind) => {
        if (!dir || !COMPASS_PORTS[dir]) return;
        if (!portPips.has(nodeKey)) portPips.set(nodeKey, new Map());
        portPips.get(nodeKey).set(dir, kind);
      };

      const appendPill = (parent, x, y, text, cls) => {
        const clean = String(text || '').trim();
        if (!clean) return;
        const w = Math.max(20, clean.length * 6.2 + 10);
        const h = 15;
        const g = this._svgEl('g', {
          class: `edge-pill ${cls || ''}`,
          transform: `translate(${x.toFixed(1)}, ${y.toFixed(1)})`
        });
        g.appendChild(this._svgEl('rect', {
          x: (-w / 2).toFixed(1),
          y: (-h / 2).toFixed(1),
          width: w.toFixed(1),
          height: h,
          rx: 5,
          class: 'edge-pill-bg'
        }));
        const t = this._svgEl('text', {
          x: 0,
          y: 0.5,
          class: 'edge-pill-text'
        });
        t.textContent = clean;
        g.appendChild(t);
        parent.appendChild(g);
      };

      // 1. Draw Smart Port-Routed Edges on this level
      for (const edge of sameFloor) {
        const bFrom = boxByKey.get(edge.from.key);
        const bTo = boxByKey.get(edge.to.key);
        if (!bFrom || !bTo) continue;

        const eg = this._svgEl('g', {
          class: `map-edge-group kind-${edge.kind}`,
          'data-from': edge.from.key,
          'data-to': edge.to.key,
          'data-edge-id': edge.id
        });

        if (edge.kind === 'selfloop') {
          const p = getPortForCommand(edge.primaryFromCmd, bFrom.cx, bFrom.cy, bFrom.cx + 10, bFrom.cy - 10);
          recordPip(edge.from.key, p.dir, 'oneway');
          const sx = bFrom.cx + p.ox;
          const sy = bFrom.cy + p.oy;
          const perpX = -p.ny;
          const perpY = p.nx;
          const loopR = 34;
          const c1x = sx + p.nx * loopR + perpX * 26;
          const c1y = sy + p.ny * loopR + perpY * 26;
          const c2x = sx + p.nx * loopR - perpX * 26;
          const c2y = sy + p.ny * loopR - perpY * 26;
          const ex = sx - perpX * 8 + p.nx * 5;
          const ey = sy - perpY * 8 + p.ny * 5;
          const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;

          eg.appendChild(this._svgEl('path', { d, class: 'map-edge-hit' }));
          eg.appendChild(this._svgEl('path', { d, class: 'map-edge oneway', 'marker-end': 'url(#arrowOneWay)' }));
          const lblText = edge.fromCmds.map(shortCmd).join('/') + ' ↺';
          appendPill(eg, sx + p.nx * (loopR + 4), sy + p.ny * (loopR + 4), lblText, 'pill-oneway');
        } else {
          const fromPort = getPortForCommand(edge.primaryFromCmd, bFrom.cx, bFrom.cy, bTo.cx, bTo.cy);
          const toPort = edge.twoWay
            ? getPortForCommand(edge.primaryToCmd, bTo.cx, bTo.cy, bFrom.cx, bFrom.cy)
            : pickFacingPort(bTo.cx, bTo.cy, bFrom.cx, bFrom.cy);

          recordPip(edge.from.key, fromPort.dir, edge.kind);
          if (edge.twoWay) recordPip(edge.to.key, toPort.dir, edge.kind);

          const obstacles = boxes.filter((b) => b.key !== edge.from.key && b.key !== edge.to.key);
          const hasArrowEnd = !edge.twoWay;
          const geom = buildSmartEdgePath(
            bFrom.cx, bFrom.cy, fromPort,
            bTo.cx, bTo.cy, toPort,
            obstacles, edge.kind, hasArrowEnd
          );

          eg.appendChild(this._svgEl('path', { d: geom.d, class: 'map-edge-hit' }));

          const pathAttrs = { d: geom.d, class: `map-edge ${edge.kind}` };
          if (edge.kind === 'oneway') {
            pathAttrs['marker-end'] = 'url(#arrowOneWay)';
          } else if (edge.kind === 'portal' && !edge.twoWay) {
            pathAttrs['marker-end'] = 'url(#arrowPortal)';
          }
          eg.appendChild(this._svgEl('path', pathAttrs));

          // Smart direction pill labels:
          // Always show on 1-way, bent 2-way, portal, curved detour, or multi-command edges;
          // also show on all edges when user toggles 🏷 Labels ON.
          const fromStr = edge.fromCmds.map(shortCmd).join('/');
          const toStr = edge.toCmds.map(shortCmd).join('/');

          if (edge.kind === 'bent') {
            appendPill(eg, geom.labelFrom.x, geom.labelFrom.y, fromStr, 'pill-bent');
            appendPill(eg, geom.labelTo.x, geom.labelTo.y, toStr, 'pill-bent');
          } else if (edge.kind === 'oneway') {
            appendPill(eg, geom.mid.x, geom.mid.y, fromStr, 'pill-oneway');
          } else if (edge.kind === 'portal') {
            const pText = edge.twoWay ? `${fromStr}↔${toStr}` : fromStr;
            appendPill(eg, geom.mid.x, geom.mid.y, pText, 'pill-portal');
          } else if (this.showAllLabels || geom.isCurved || edge.fromCmds.length > 1 || edge.toCmds.length > 1) {
            appendPill(eg, geom.mid.x, geom.mid.y, `${fromStr}↔${toStr}`, 'pill-twoway');
          }
        }

        // Hover edge for crystal-clear explanation of the transition
        eg.addEventListener('mouseenter', (e) => {
          this.highlightEdge(edge.id);
          this.showEdgeTooltip(e, edge);
        });
        eg.addEventListener('mousemove', (e) => this.moveTooltip(e));
        eg.addEventListener('mouseleave', () => {
          this.clearMapHighlights();
          this.el.mapTooltip.classList.add('hidden');
        });

        this.el.mapEdges.appendChild(eg);
      }

      // 2. Draw Room Nodes
      for (const node of floorNodes) {
        const cx = node.x * STEP_X;
        const cy = node.y * STEP_Y;
        const isCurrent = node.key === this.mapper.currentKey;
        const isDup = dupNames[node.name.toLowerCase()] > 1;
        const xLinks = crossFloor.get(node.key) || [];
        const upLink = xLinks.find((l) => l.direction === 'up');
        const downLink = xLinks.find((l) => l.direction === 'down');
        const hasItems = node.items && node.items.length > 0;

        const g = this._svgEl('g', {
          class: `map-node ${isCurrent ? 'current' : ''} ${node.isDark ? 'dark-room' : ''} ${node.pinned ? 'pinned-room' : ''}`,
          transform: `translate(${cx.toFixed(1)}, ${cy.toFixed(1)})`,
          'data-key': node.key
        });

        g.appendChild(this._svgEl('rect', {
          x: -HALF_W, y: -HALF_H, width: CARD_W, height: CARD_H, class: 'map-node-rect'
        }));

        // Render subtle compass port attachment pips on the room border
        const pips = portPips.get(node.key);
        if (pips) {
          for (const [dir, kind] of pips.entries()) {
            const p = COMPASS_PORTS[dir];
            if (!p) continue;
            g.appendChild(this._svgEl('circle', {
              cx: p.ox,
              cy: p.oy,
              r: 3.1,
              class: `port-pip kind-${kind}`
            }));
          }
        }

        const icon = this._svgEl('text', { x: 0, y: -7, class: 'map-node-icon' });
        icon.textContent = this.mapper.getNodeIcon(node);
        g.appendChild(icon);

        const shortNm = this.shortLabel(node.name, isDup ? 10 : 14);
        const lbl = this._svgEl('text', { x: 0, y: 15, class: 'map-node-label' });
        lbl.textContent = isDup && node.objId ? `${shortNm} #${node.objId}` : shortNm;
        g.appendChild(lbl);

        // Item glint badge (top-right)
        if (hasItems) {
          g.appendChild(this._svgEl('circle', {
            cx: HALF_W - 10, cy: -HALF_H + 9, r: 4.5, fill: '#fde047', stroke: '#0c0f16', 'stroke-width': 1.5
          }));
        }

        // User note or pinned badge (top-left)
        if (node.note) {
          const noteTxt = this._svgEl('text', { x: -HALF_W + 12, y: -HALF_H + 13, 'font-size': 10.5, 'text-anchor': 'middle' });
          noteTxt.textContent = '📝';
          g.appendChild(noteTxt);
        } else if (node.pinned && this.arrangeMode) {
          const pinTxt = this._svgEl('text', { x: -HALF_W + 12, y: -HALF_H + 13, 'font-size': 10, 'text-anchor': 'middle' });
          pinTxt.textContent = '📌';
          g.appendChild(pinTxt);
        }

        // Clickable cross-floor portal badges (bottom-right) -> click to jump to that floor!
        if (upLink || downLink) {
          const badgeText = upLink && downLink ? '⇅' : upLink ? `▲L${upLink.target.z > 0 ? '+' + upLink.target.z : upLink.target.z}` : `▼L${downLink.target.z}`;
          const bw = Math.max(20, badgeText.length * 5.6 + 8);
          const bg = this._svgEl('g', {
            class: 'floor-jump-badge',
            transform: `translate(${HALF_W - bw / 2 - 4}, ${HALF_H - 9})`
          });
          bg.appendChild(this._svgEl('rect', {
            x: (-bw / 2).toFixed(1), y: -7.5, width: bw.toFixed(1), height: 15, rx: 4, class: 'floor-jump-rect'
          }));
          const st = this._svgEl('text', { x: 0, y: 0.5, class: 'floor-jump-text' });
          st.textContent = badgeText;
          bg.appendChild(st);

          const jumpTarget = (upLink || downLink).target;
          bg.addEventListener('click', (e) => {
            e.stopPropagation();
            this.mapper.viewingFloor = jumpTarget.z;
            this.cam.x = -(jumpTarget.x * STEP_X);
            this.cam.y = -(jumpTarget.y * STEP_Y);
            this.renderLiveMap();
          });
          g.appendChild(bg);
        }

        // Hover tooltip + neighbor/path highlight, Click-to-Fast-Travel, Double-Click Note/Unpin
        g.addEventListener('mouseenter', (e) => {
          this.highlightNodeAndPath(node.key, floorNodes.length);
          this.showTooltip(e, node, isDup);
        });
        g.addEventListener('mousemove', (e) => this.moveTooltip(e));
        g.addEventListener('mouseleave', () => {
          this.clearMapHighlights();
          this.el.mapTooltip.classList.add('hidden');
        });
        g.addEventListener('click', (e) => {
          if (this.arrangeMode || e.shiftKey) return;
          this.fastTravelTo(node);
        });
        g.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          if (this.arrangeMode && node.pinned) {
            this.mapper.unpinNode(node.key);
            this.persistMap();
            this.renderLiveMap();
            return;
          }
          this.openNoteModal(node);
        });

        this.el.mapNodes.appendChild(g);
      }

      // 3. Draw pulsing player brass lantern beacon on current room
      if (curNode && curNode.z === viewingFloor) {
        const cx = curNode.x * STEP_X;
        const cy = curNode.y * STEP_Y;
        const pg = this._svgEl('g', { transform: `translate(${cx.toFixed(1)}, ${(cy - HALF_H - 10).toFixed(1)})`, style: 'pointer-events:none;' });
        pg.appendChild(this._svgEl('circle', { cx: 0, cy: 0, r: 14, class: 'player-pulse-ring' }));
        pg.appendChild(this._svgEl('circle', {
          cx: 0, cy: 0, r: 11.5, fill: '#1b2230', stroke: '#fbbf24', 'stroke-width': 2, filter: 'url(#glowAmber)'
        }));
        // Self-contained vector brass lantern (stays crisp in exported SVG files too)
        const lg = this._svgEl('g', { transform: 'translate(-7.5, -7.8) scale(0.47)' });
        lg.appendChild(this._svgEl('path', { d: 'M10 10.5C10 6.5 12.5 5 16 5s6 1.5 6 5.5', fill: 'none', stroke: '#fbbf24', 'stroke-width': 2, 'stroke-linecap': 'round' }));
        lg.appendChild(this._svgEl('path', { d: 'M11 8h10l1.5 2.5h-13z', fill: '#d97706' }));
        lg.appendChild(this._svgEl('rect', { x: 10.8, y: 10.5, width: 10.4, height: 11.5, rx: 3, fill: '#fde047', stroke: '#f59e0b', 'stroke-width': 1.4 }));
        lg.appendChild(this._svgEl('path', { d: 'M16 12.8c1.7 2.1 2.2 3.5 2.2 4.7a2.2 2.2 0 0 1-4.4 0c0-1.2.5-2.6 2.2-4.7z', fill: '#ffffff' }));
        lg.appendChild(this._svgEl('path', { d: 'M10 22.5h12l1.4 4.5H8.6z', fill: '#b45309', stroke: '#fbbf24', 'stroke-width': 1.1, 'stroke-linejoin': 'round' }));
        pg.appendChild(lg);
        this.el.mapPlayer.appendChild(pg);
      }

      this.applyCamera();
    }

    highlightEdge(edgeId) {
      this.el.mapEdges.querySelectorAll('.map-edge-group').forEach((g) => {
        const match = g.dataset.edgeId === edgeId;
        g.classList.toggle('edge-highlight', match);
        g.classList.toggle('edge-dim', !match);
      });
    }

    highlightNodeAndPath(nodeKey, floorNodeCount) {
      const dimOthers = floorNodeCount >= 6;
      const pathPairs = new Set();

      // Preview shortest walkable route from current room to hovered room!
      if (!this.arrangeMode && this.mapper && this.mapper.currentKey && nodeKey !== this.mapper.currentKey) {
        const plan = this.mapper.findPathDetailed(this.mapper.currentKey, nodeKey);
        if (plan && plan.steps.length > 0) {
          for (const st of plan.steps) {
            pathPairs.add(`${st.fromKey}|${st.toKey}`);
            pathPairs.add(`${st.toKey}|${st.fromKey}`);
          }
        }
      }

      this.el.mapEdges.querySelectorAll('.map-edge-group').forEach((g) => {
        const f = g.dataset.from;
        const t = g.dataset.to;
        const onPath = pathPairs.has(`${f}|${t}`);
        const incident = f === nodeKey || t === nodeKey;
        g.classList.toggle('edge-path-preview', onPath);
        g.classList.toggle('edge-highlight', !onPath && incident);
        g.classList.toggle('edge-dim', dimOthers && !onPath && !incident);
      });
    }

    clearMapHighlights() {
      this.el.mapEdges.querySelectorAll('.map-edge-group').forEach((g) => {
        g.classList.remove('edge-highlight', 'edge-dim', 'edge-path-preview');
      });
    }

    fastTravelTo(targetNode) {
      if (!this.vm || !this.mapper || this.vm.halted) return;
      this.cancelAutoWalk();

      if (targetNode.key === this.mapper.currentKey) {
        this.sendCommand('look');
        return;
      }

      const plan = this.mapper.findPathDetailed(this.mapper.currentKey, targetNode.key);
      if (!plan || plan.steps.length === 0) {
        this.sound.error();
        this.appendSystemLog(`No known walkable path from here to "${targetNode.name}" yet.`, 'error');
        return;
      }

      const cmdList = plan.steps.map((s) => s.cmd);
      if (plan.steps.length > 1 || plan.hasInferred) {
        const suffix = plan.hasInferred ? ' (includes untested return)' : '';
        this.appendSystemLog(`⚡ Auto-walking to ${targetNode.name}: ${cmdList.join(' → ')}${suffix}`, 'info');
      }

      let idx = 0;
      const stepNext = () => {
        if (idx >= plan.steps.length || !this.vm || this.vm.halted) {
          this.walkTimer = null;
          return;
        }
        const beforeKey = this.mapper.currentKey;
        const step = plan.steps[idx++];
        this._suppressAutoRead = idx < plan.steps.length;
        this.sendCommand(step.cmd);
        this._suppressAutoRead = false;

        // Stop immediately if movement was blocked
        if (this.mapper.currentKey === beforeKey) {
          this.walkTimer = null;
          if (idx < plan.steps.length || step.inferred) {
            this.appendSystemLog(`⚠ Auto-walk stopped: "${step.cmd}" did not lead onward.`, 'error');
          }
          return;
        }

        // CRITICAL NON-EUCLIDEAN SAFETY CHECK:
        // Verify we actually landed in the predicted room! If a non-Euclidean exit or
        // teleporter sent us somewhere unexpected, stop safely so we don't wander blindly.
        if (this.mapper.currentKey !== step.toKey) {
          this.walkTimer = null;
          const actual = this.mapper.nodes[this.mapper.currentKey];
          const expected = this.mapper.nodes[step.toKey];
          this.appendSystemLog(
            `⚠ Auto-walk stopped: "${step.cmd}" led to ${actual ? actual.name : 'another room'} instead of ${expected ? expected.name : 'expected room'} — map updated!`,
            'info'
          );
          return;
        }

        if (idx < plan.steps.length) {
          this.walkTimer = setTimeout(stepNext, 165);
        } else {
          this.walkTimer = null;
        }
      };
      stepNext();
    }

    cancelAutoWalk() {
      if (this.walkTimer) {
        clearTimeout(this.walkTimer);
        this.walkTimer = null;
      }
    }

    /* ---------- Map Camera Helpers ---------- */
    recenterOnPlayer() {
      if (!this.mapper) return;
      const node = this.mapper.getCurrentNode();
      if (!node) return;
      this.mapper.viewingFloor = node.z;
      this.cam.x = -(node.x * STEP_X);
      this.cam.y = -(node.y * STEP_Y);
      this.renderLiveMap();
    }

    fitFloorInView(fl = this.mapper ? this.mapper.viewingFloor : 0) {
      if (!this.mapper) return;
      const nodes = Object.values(this.mapper.nodes).filter((n) => n.z === fl);
      if (nodes.length === 0) return;

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of nodes) {
        const cx = n.x * STEP_X;
        const cy = n.y * STEP_Y;
        minX = Math.min(minX, cx - HALF_W - 24);
        maxX = Math.max(maxX, cx + HALF_W + 24);
        minY = Math.min(minY, cy - HALF_H - 36);
        maxY = Math.max(maxY, cy + HALF_H + 24);
      }

      const spanW = Math.max(220, maxX - minX);
      const spanH = Math.max(180, maxY - minY);
      const fitZoom = Math.min(680 / spanW, 470 / spanH);
      this.cam.zoom = Math.max(0.35, Math.min(1.35, fitZoom));
      this.cam.x = -((minX + maxX) / 2);
      this.cam.y = -((minY + maxY) / 2);
      this.applyCamera();
    }

    centerMapOnFloor(fl) {
      const nodes = Object.values(this.mapper.nodes).filter((n) => n.z === fl);
      if (nodes.length === 0) return;
      const avgX = nodes.reduce((s, n) => s + n.x * STEP_X, 0) / nodes.length;
      const avgY = nodes.reduce((s, n) => s + n.y * STEP_Y, 0) / nodes.length;
      this.cam.x = -avgX;
      this.cam.y = -avgY;
      this.applyCamera();
    }

    adjustZoom(factor) {
      this.cam.zoom = Math.max(0.32, Math.min(2.2, this.cam.zoom * factor));
      this.applyCamera();
    }

    applyCamera() {
      this.el.liveMapSvg.setAttribute('viewBox', '-360 -260 720 520');
      this.el.mapCamera.setAttribute(
        'transform',
        `scale(${this.cam.zoom.toFixed(3)}) translate(${this.cam.x.toFixed(1)}, ${this.cam.y.toFixed(1)})`
      );
    }

    clientToMapCoords(clientX, clientY) {
      const rect = this.el.liveMapSvg.getBoundingClientRect();
      // Compute uniform preserveAspectRatio meet scaling for viewBox 720x520
      const scale = Math.min(rect.width / 720, rect.height / 520);
      const svgX = (clientX - (rect.left + rect.width / 2)) / scale;
      const svgY = (clientY - (rect.top + rect.height / 2)) / scale;
      return {
        x: svgX / this.cam.zoom - this.cam.x,
        y: svgY / this.cam.zoom - this.cam.y
      };
    }

    showEdgeTooltip(e, edge) {
      const tip = this.el.mapTooltip;
      const shortCmd = window.shortCommandLabel || ((c) => String(c || '').toUpperCase());
      const fCmds = edge.fromCmds.map(shortCmd).join(', ');
      const tCmds = edge.toCmds.map(shortCmd).join(', ');
      const fName = this.esc(edge.from.name);
      const tName = this.esc(edge.to.name);

      let lines;
      if (edge.kind === 'selfloop') {
        lines = [
          `<strong>${fName} ↺</strong>`,
          `<span style="color:#fbbf24">Self-loop via ${this.esc(fCmds)} (returns to same room)</span>`
        ];
      } else if (edge.kind === 'twoway') {
        lines = [
          `<strong>${fName} ↔ ${tName}</strong>`,
          `<span style="color:#93c5fd">Symmetric 2-way: ${this.esc(fCmds)} ↔ ${this.esc(tCmds)}</span>`
        ];
      } else if (edge.kind === 'bent') {
        lines = [
          `<strong>${fName} ↔ ${tName}</strong>`,
          `<span style="color:#2dd4bf">Bent 2-way (non-Euclidean angle):</span>`,
          `<span style="color:#cbd5e1">${fName} → <b>${this.esc(fCmds)}</b> · ${tName} → <b>${this.esc(tCmds)}</b></span>`
        ];
      } else if (edge.kind === 'portal') {
        lines = [
          `<strong>${fName} ${edge.twoWay ? '↔' : '→'} ${tName}</strong>`,
          `<span style="color:#c4b5fd">Portal / Special: ${this.esc(fCmds)}${edge.twoWay ? ` ↔ ${this.esc(tCmds)}` : ' (1-way)'}</span>`
        ];
      } else {
        lines = [
          `<strong>${fName} → ${tName}</strong>`,
          `<span style="color:#fbbf24">One-way / Non-reciprocal exit: <b>${this.esc(fCmds)}</b></span>`,
          `<span style="color:#9aa8c7">Going the opposite direction from ${tName} does not return here (or hasn't been mapped yet).</span>`
        ];
      }

      tip.innerHTML = lines.join('<br/>');
      tip.classList.remove('hidden');
      this.moveTooltip(e);
    }

    showTooltip(e, node, isDup) {
      const tip = this.el.mapTooltip;
      const shortCmd = window.shortCommandLabel || ((c) => String(c || '').toUpperCase());
      const lines = [
        `<strong>${this.esc(node.name)}${isDup && node.objId ? ` (#${node.objId})` : ''}</strong>`,
        `<span style="color:#9aa8c7">Level ${node.z >= 0 ? '+' + node.z : node.z} · Visits: ${node.visits}${node.pinned ? ' · 📌 Pinned' : ''}</span>`
      ];

      // Detailed exit list showing where each exit goes & whether it's 2-way, bent, or 1-way
      const exitEntries = Object.entries(node.exits || {});
      if (exitEntries.length > 0) {
        const exitLines = exitEntries.slice(0, 6).map(([cmd, tk]) => {
          const target = this.mapper.nodes[tk];
          if (!target) return `${shortCmd(cmd)} → ?`;
          if (tk === node.key) return `<span style="color:#fbbf24">${this.esc(shortCmd(cmd))} ↺ (self)</span>`;
          const revCmds = Object.entries(target.exits || {})
            .filter(([, revTk]) => revTk === node.key)
            .map(([rc]) => rc);
          const dv = window.DIR_VECTORS && window.DIR_VECTORS[cmd];
          const hasSym = dv && revCmds.includes(dv.opp);
          const flTag = target.z !== node.z ? ` [L${target.z >= 0 ? '+' + target.z : target.z}]` : '';
          if (hasSym) {
            return `<span style="color:#93c5fd">${this.esc(shortCmd(cmd))} ↔ ${this.esc(target.name)}${flTag}</span>`;
          } else if (revCmds.length > 0) {
            return `<span style="color:#2dd4bf">${this.esc(shortCmd(cmd))} ↔ ${this.esc(target.name)}${flTag} (back: ${this.esc(revCmds.map(shortCmd).join('/'))})</span>`;
          }
          return `<span style="color:#fbbf24">${this.esc(shortCmd(cmd))} → ${this.esc(target.name)}${flTag} (1-way)</span>`;
        });
        lines.push(exitLines.join('<br/>'));
        if (exitEntries.length > 6) {
          lines.push(`<span style="color:#9aa8c7">+${exitEntries.length - 6} more exits</span>`);
        }
      }

      const blockedDirs = Object.keys(node.blockedExits || {});
      if (blockedDirs.length > 0) {
        lines.push(`<span style="color:#f87171">Blocked: ${this.esc(blockedDirs.map(shortCmd).join(', '))}</span>`);
      }

      if (node.items && node.items.length) {
        lines.push(`<span style="color:#fde68a">Nearby: ${this.esc(node.items.slice(0, 5).join(', '))}</span>`);
      }
      if (node.note) lines.push(`<span style="color:#86efac">📝 ${this.esc(node.note)}</span>`);

      // Route preview line
      if (!this.arrangeMode && this.mapper.currentKey && node.key !== this.mapper.currentKey) {
        const plan = this.mapper.findPathDetailed(this.mapper.currentKey, node.key);
        if (plan && plan.steps.length > 0) {
          const route = plan.steps.map((s) => shortCmd(s.cmd)).join(' → ');
          lines.push(
            `<span style="color:#4ade80">⚡ Click to walk: ${this.esc(route)}${plan.hasInferred ? ' (untested)' : ''}</span>`
          );
        } else {
          lines.push(`<span style="color:#94a3b8">No confirmed walk path from here yet</span>`);
        }
      }

      tip.innerHTML = lines.join('<br/>');
      tip.classList.remove('hidden');
      this.moveTooltip(e);
    }

    moveTooltip(e) {
      const rect = this.el.mapViewport.getBoundingClientRect();
      const tipW = this.el.mapTooltip.offsetWidth || 230;
      const tipH = this.el.mapTooltip.offsetHeight || 100;
      const x = Math.min(rect.width - tipW - 8, Math.max(8, e.clientX - rect.left + 14));
      const y = Math.min(rect.height - tipH - 8, Math.max(8, e.clientY - rect.top - 10));
      this.el.mapTooltip.style.left = `${x}px`;
      this.el.mapTooltip.style.top = `${y}px`;
    }

    /* ---------- Room Notes ---------- */
    openNoteModal(node) {
      this.editingNoteKey = node.key;
      this.el.noteModalTitle.textContent = `Note for ${node.name}`;
      this.el.noteInput.value = node.note || '';
      this.el.noteModal.classList.remove('hidden');
      this.el.noteInput.focus();
    }

    closeNoteModal() {
      this.editingNoteKey = null;
      this.el.noteModal.classList.add('hidden');
    }

    saveRoomNote() {
      if (this.editingNoteKey && this.mapper) {
        this.mapper.setNote(this.editingNoteKey, this.el.noteInput.value);
        this.persistMap();
        this.renderLiveMap();
      }
      this.closeNoteModal();
    }

    /* ---------- Save / Restore / Map Persistence & Exports ---------- */
    _saveKey() {
      return `zorkmap_save_${this.vm.getStorySignature()}`;
    }

    _mapKey() {
      return `zorkmap_map_${this.vm.getStorySignature()}`;
    }

    persistMap() {
      if (!this.vm || !this.mapper) return;
      try {
        localStorage.setItem(this._mapKey(), JSON.stringify(this.mapper.exportJSON()));
      } catch (_) {}
    }

    loadPersistedMap() {
      if (!this.vm || !this.mapper) return;
      try {
        const raw = localStorage.getItem(this._mapKey());
        if (raw) this.mapper.importJSON(JSON.parse(raw));
      } catch (_) {}
    }

    resetLiveMap() {
      if (!this.vm || !this.mapper) return;
      localStorage.removeItem(this._mapKey());
      this.mapper.reset();
      this.mapper.observe(this.vm.getLiveGameInfo(), null, '');
      this.persistMap();
      this.recenterOnPlayer();
      this.syncUI();
      this.appendSystemLog('Live map cleared and re-anchored at your current room.', 'info');
    }

    handleVmSave(snap) {
      try {
        const bundle = { vm: snap, map: this.mapper ? this.mapper.exportJSON() : null, savedAt: new Date().toISOString() };
        localStorage.setItem(this._saveKey(), JSON.stringify(bundle));
        this.sound.save();
        return true;
      } catch (_) {
        return false;
      }
    }

    handleVmRestore() {
      try {
        const raw = localStorage.getItem(this._saveKey());
        if (!raw) return null;
        const bundle = JSON.parse(raw);
        if (!bundle || !bundle.vm) return null;
        if (bundle.map && this.mapper) this.mapper.importJSON(bundle.map);
        this.reportedScoreOverride = null;
        this.reportedScoreBase = null;
        this.reportedInventoryItems = [];
        this.wornIds.clear();
        this.unopenableIds.clear();
        this._justRestored = true;
        this.sound.save();
        return bundle.vm;
      } catch (_) {
        return null;
      }
    }

    quickSave() {
      if (!this.vm) return;
      this.cancelAutoWalk();
      // Prefer native in-game `save` command so Save button & typed `save` behave identically
      if (
        !this.vm.halted &&
        this.vm.waitingFor &&
        this.vm.waitingFor.kind === 'read' &&
        this.vm.lookupDictionary('save') !== 0
      ) {
        this.sendCommand('save');
        return;
      }
      const ok = this.handleVmSave(this.vm.createSnapshot('prompt'));
      this.appendSystemLog(ok ? '💾 Quick Save stored in browser (including Live Map).' : 'Quick Save failed.', ok ? 'success' : 'error');
    }

    quickRestore() {
      if (!this.vm) return;
      this.cancelAutoWalk();
      // Prefer native in-game `restore` command when awaiting normal command input
      if (
        !this.vm.halted &&
        this.vm.waitingFor &&
        this.vm.waitingFor.kind === 'read' &&
        this.vm.lookupDictionary('restore') !== 0
      ) {
        this.sendCommand('restore');
        return;
      }
      // Fallback when game has halted/quit or is paused on read_char: restore & resume to prompt cleanly
      const snap = this.handleVmRestore();
      if (snap && this.vm.resumeRestoredSnapshot(snap)) {
        this.lastOutputChunk = '';
        this.observeAfterRun(null);
        this.recenterOnPlayer();
        this.appendSystemLog('⏮ Saved game restored!', 'success');
      } else {
        this.sound.error();
        this.appendSystemLog('No saved game found for this story yet.', 'error');
      }
    }

    exportSaveFile() {
      if (!this.vm) {
        this.sound.error();
        this.appendSystemLog('Load a story file before exporting a save.', 'error');
        return;
      }
      const bundle = {
        fileName: this.storyFileName,
        savedAt: new Date().toISOString(),
        vm: this.vm.createSnapshot('prompt'),
        map: this.mapper ? this.mapper.exportJSON() : null
      };
      const fileName = `${this.storyFileName.replace(/\.[^.]+$/, '')}.zsave.json`;
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      this.triggerBlobDownload(blob, fileName);
      this.appendSystemLog(`Exported "${fileName}" to your Downloads folder (VM + Live Map).`, 'success');
    }

    async importSaveFile(file) {
      if (!this.vm) {
        this.sound.error();
        this.appendSystemLog('Load the matching story file first before importing a .zsave.json file.', 'error');
        return;
      }
      try {
        const text = await file.text();
        const bundle = JSON.parse(text);
        if (!bundle.vm || !this.vm.resumeRestoredSnapshot(bundle.vm)) {
          throw new Error('Save file does not match the currently loaded story.');
        }
        if (bundle.map && this.mapper) this.mapper.importJSON(bundle.map);
        this.lastOutputChunk = '';
        this.reportedScoreOverride = null;
        this.reportedScoreBase = null;
        this.reportedInventoryItems = [];
        this.wornIds.clear();
        this.unopenableIds.clear();
        this.observeAfterRun(null);
        this.recenterOnPlayer();
        this.appendSystemLog(`Imported save file "${file.name}" successfully!`, 'success');
      } catch (err) {
        this.sound.error();
        this.appendSystemLog(`Import failed: ${err.message}`, 'error');
      }
    }

    exportMapSvg() {
      if (!this.mapper) return;
      const serializer = new XMLSerializer();
      const svgStr = serializer.serializeToString(this.el.liveMapSvg);
      const blob = new Blob([svgStr], { type: 'image/svg+xml' });
      const fileName = `${(this.storyFileName || 'zork').replace(/\.[^.]+$/, '')}-map-L${this.mapper.viewingFloor}.svg`;
      this.triggerBlobDownload(blob, fileName);
      this.appendSystemLog(`Exported "${fileName}" to your Downloads folder.`, 'success');
    }

    printAsciiMap() {
      if (!this.mapper) return;
      const ascii = this.mapper.buildAsciiFloor(this.mapper.viewingFloor);
      this.appendSystemLog(ascii, 'ascii');
    }

    /* ---------- Voice Narrator UI Helpers ---------- */
    initVoiceUI() {
      if (!this.voice.supported) {
        this.el.btnVoiceToggle.disabled = true;
        this.el.btnVoiceToggle.title = 'Text-to-Speech is not supported in this browser';
        this.el.voiceBar.classList.add('hidden');
        return;
      }

      this.el.voiceRate.value = String(this.voice.rate);
      this.syncVoiceAutoButton();
      this.syncVoiceBarVisibility();
      this.populateVoiceList();

      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', () => this.populateVoiceList());
      } else {
        window.speechSynthesis.onvoiceschanged = () => this.populateVoiceList();
      }
    }

    populateVoiceList() {
      const voices = this.voice.refreshVoices();
      const sel = this.el.voiceSelect;
      sel.innerHTML = '';

      if (voices.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Default Voice';
        sel.appendChild(opt);
        return;
      }

      const selectedVoice = this.voice.getSelectedVoice();
      for (const v of voices) {
        const opt = document.createElement('option');
        opt.value = v.voiceURI;
        const cleanName = v.name.replace(/^Microsoft\s+/i, '').replace(/\s*-\s*English.*$/i, '');
        opt.textContent = `${cleanName} (${v.lang})`;
        if (selectedVoice && v.voiceURI === selectedVoice.voiceURI) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }
    }

    syncVoiceBarVisibility() {
      const show = this.voice.barVisible;
      this.el.voiceBar.classList.toggle('hidden', !show);
      this.el.btnVoiceToggle.classList.toggle('active', show);
      this.el.btnVoiceToggle.setAttribute('aria-pressed', String(show));
    }

    syncVoiceAutoButton() {
      const on = this.voice.autoRead;
      this.el.btnVoiceAuto.classList.toggle('auto-on', on);
      this.el.btnVoiceAuto.setAttribute('aria-pressed', String(on));
      this.el.btnVoiceAuto.title = on
        ? 'Auto-Read is ON — click to turn off automatic narration'
        : 'Auto-Read is OFF — click to automatically read new story output aloud';
    }

    syncVoiceSpeakingState(isSpeaking) {
      if (this.el.btnVoiceStop) {
        this.el.btnVoiceStop.classList.toggle('hidden', !isSpeaking);
      }
      if (this.el.voiceSpeakingDot) {
        this.el.voiceSpeakingDot.classList.toggle('hidden', !isSpeaking);
      }
    }

    updateSelectionState() {
      if (!this.voice.supported) return;
      const sel = window.getSelection ? window.getSelection().toString().trim() : '';
      this.currentSelectionText = sel;
      const hasSel = sel.length > 0;
      this.el.btnReadSelection.disabled = !hasSel;
      this.el.btnReadSelection.classList.toggle('selection-ready', hasSel);
    }

    /* ---------- About & GitHub Updater ---------- */
    initVersionUI() {
      this.el.appVersionBadge.textContent = APP_VERSION;
      this.el.aboutCurrentVersion.textContent = APP_VERSION;
      this.el.aboutRepoLink.href = GITHUB_REPO_URL;
      this.el.aboutReleasesLink.href = `${GITHUB_REPO_URL}/releases`;

      if ('showDirectoryPicker' in window && window.isSecureContext) {
        this.el.btnInstallFolder.classList.remove('hidden');
      }

      // Silent background check so header dot alerts when a newer release exists
      this.checkForUpdates({ silent: true });
    }

    openAboutModal() {
      this.el.aboutModal.classList.remove('hidden');
      this.el.aboutInstallProgress.classList.add('hidden');
      if (!this.latestRelease) {
        this.checkForUpdates({ silent: false });
      }
    }

    closeAboutModal() {
      this.el.aboutModal.classList.add('hidden');
    }

    setUpdateStatus(text, tone) {
      this.el.aboutUpdateStatus.textContent = text;
      this.el.aboutUpdateStatus.className = `about-status-pill ${tone}`;
    }

    getLocalFolderHint() {
      if (window.location.protocol === 'file:') {
        try {
          let p = decodeURIComponent(window.location.pathname || '');
          // Windows file:///C:/Folder/index.html -> C:\Folder
          if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
          const idx = p.lastIndexOf('/');
          if (idx > 0) p = p.slice(0, idx);
          return p.replace(/\//g, '\\');
        } catch (_) {}
      }
      return '.\\ZorkMapExplorer';
    }

    buildPowerShellUpdateCommand(zipUrl) {
      const targetDir = this.getLocalFolderHint().replace(/'/g, "''");
      const safeUrl = String(zipUrl).replace(/'/g, "''");
      return `$d='${targetDir}'; $t="$env:TEMP\\zme_upd"; $z="$t.zip"; Invoke-WebRequest -Uri '${safeUrl}' -OutFile $z; Expand-Archive -Path $z -DestinationPath $t -Force; $s=Get-ChildItem $t -Filter index.html -Recurse | Select-Object -First 1; Copy-Item "$($s.DirectoryName)\\*" $d -Recurse -Force; Remove-Item $z,$t -Recurse -Force`;
    }

    async checkForUpdates({ silent = false } = {}) {
      if (!silent) {
        this.setUpdateStatus('Checking…', 'checking');
        this.el.btnCheckUpdates.disabled = true;
        this.el.aboutInstallProgress.classList.add('hidden');
      }

      try {
        let releaseInfo = null;
        const headers = { Accept: 'application/vnd.github+json' };
        const res = await fetch(GITHUB_RELEASES_API, { headers, cache: 'no-store' });

        if (res.ok) {
          const data = await res.json();
          const zipAsset = (data.assets || []).find((a) => /\.zip$/i.test(a.name || ''));
          releaseInfo = {
            tag: data.tag_name,
            name: data.name || `Release ${data.tag_name}`,
            publishedAt: data.published_at || '',
            notes: (data.body || '').trim(),
            htmlUrl: data.html_url || `${GITHUB_REPO_URL}/releases/tag/${data.tag_name}`,
            zipName: zipAsset ? zipAsset.name : `ZorkMapExplorer-${data.tag_name}.zip`,
            zipUrl: zipAsset
              ? zipAsset.browser_download_url
              : (data.zipball_url || `${GITHUB_REPO_URL}/archive/refs/tags/${data.tag_name}.zip`)
          };
        } else if (res.status === 404) {
          // Fallback to tags if no formal GitHub Release has been published yet
          const tagRes = await fetch(GITHUB_TAGS_API, { headers, cache: 'no-store' });
          if (!tagRes.ok) throw new Error(`GitHub API returned HTTP ${tagRes.status}`);
          const tags = await tagRes.json();
          if (!Array.isArray(tags) || tags.length === 0) {
            throw new Error('No releases or tags found on GitHub yet.');
          }
          const latestTag = tags[0].name;
          releaseInfo = {
            tag: latestTag,
            name: `Tag ${latestTag}`,
            publishedAt: '',
            notes: '',
            htmlUrl: `${GITHUB_REPO_URL}/releases/tag/${latestTag}`,
            zipName: `ZorkMapExplorer-${latestTag}.zip`,
            zipUrl: `${GITHUB_REPO_URL}/archive/refs/tags/${latestTag}.zip`
          };
        } else {
          throw new Error(`GitHub API returned HTTP ${res.status}`);
        }

        this.latestRelease = releaseInfo;
        const cmp = compareVersions(releaseInfo.tag, APP_VERSION);
        const hasUpdate = cmp > 0;

        this.el.aboutLatestVersion.textContent = releaseInfo.tag;
        this.el.aboutReleasesLink.href = releaseInfo.htmlUrl;
        this.el.aboutUpdateDot.classList.toggle('hidden', !hasUpdate);

        if (hasUpdate) {
          this.setUpdateStatus(`Update ${releaseInfo.tag} available`, 'available');
          this.el.btnInstallZip.textContent = `⬇ Download & Install ${releaseInfo.tag}`;
        } else if (cmp === 0) {
          this.setUpdateStatus('Up to date', 'up-to-date');
          this.el.btnInstallZip.textContent = `⬇ Re-download ${releaseInfo.tag} ZIP`;
        } else {
          this.setUpdateStatus('Ahead of release', 'up-to-date');
          this.el.btnInstallZip.textContent = `⬇ Download ${releaseInfo.tag} ZIP`;
        }

        this.el.btnInstallZip.disabled = false;
        this.el.btnInstallFolder.disabled = false;

        // Display release metadata & notes
        this.el.aboutReleaseName.textContent = releaseInfo.name;
        this.el.aboutReleaseDate.textContent = releaseInfo.publishedAt
          ? new Date(releaseInfo.publishedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
          : '';
        this.el.aboutReleaseNotes.textContent =
          releaseInfo.notes || 'No release notes provided for this version.';
        this.el.aboutReleaseBox.classList.remove('hidden');

        // Prepare one-line PowerShell installer for effortless local file:// updates
        this.el.aboutPsCmd.textContent = this.buildPowerShellUpdateCommand(releaseInfo.zipUrl);
        this.el.aboutPsBox.classList.remove('hidden');
      } catch (err) {
        if (!silent) {
          this.setUpdateStatus('Check failed', 'error');
          this.showInstallProgress(`Could not reach GitHub: ${err.message}`, 'error');
        }
      } finally {
        this.el.btnCheckUpdates.disabled = false;
      }
    }

    showInstallProgress(msg, tone = '') {
      this.el.aboutInstallProgress.textContent = msg;
      this.el.aboutInstallProgress.className = `about-progress ${tone}`.trim();
      this.el.aboutInstallProgress.classList.remove('hidden');
    }

    downloadLatestReleaseZip() {
      if (!this.latestRelease || !this.latestRelease.zipUrl) return;
      const a = document.createElement('a');
      a.href = this.latestRelease.zipUrl;
      a.download = this.latestRelease.zipName || 'ZorkMapExplorer-latest.zip';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.showInstallProgress(
        `Downloading ${this.latestRelease.zipName} from GitHub…\nExtract the ZIP over your ZorkMapExplorer folder and refresh the browser (or run the one-line PowerShell installer below).`,
        'success'
      );
    }

    async installLatestToFolder() {
      if (!this.latestRelease) return;
      if (!('showDirectoryPicker' in window) || !window.isSecureContext) {
        this.downloadLatestReleaseZip();
        return;
      }

      try {
        const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        this.el.btnInstallFolder.disabled = true;
        const tag = this.latestRelease.tag;
        let updatedCount = 0;

        for (let i = 0; i < RELEASE_FILES.length; i++) {
          const fname = RELEASE_FILES[i];
          this.showInstallProgress(`Installing ${tag} (${i + 1}/${RELEASE_FILES.length}): fetching ${fname}…`);
          const url = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${encodeURIComponent(tag)}/${fname}`;
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) continue;
          const content = await res.text();
          const fileHandle = await dirHandle.getFileHandle(fname, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(content);
          await writable.close();
          updatedCount += 1;
        }

        if (updatedCount === 0) {
          throw new Error('No release files could be downloaded from GitHub.');
        }

        this.sound.save();
        this.showInstallProgress(
          `✅ Installed ${tag} (${updatedCount} files updated). Reloading page in 2 seconds…`,
          'success'
        );
        setTimeout(() => window.location.reload(), 2000);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          this.showInstallProgress('Folder selection cancelled.', '');
        } else {
          this.sound.error();
          this.showInstallProgress(`Direct folder install failed: ${err.message}\nYou can use "Download Latest ZIP" or the PowerShell installer below instead.`, 'error');
        }
      } finally {
        this.el.btnInstallFolder.disabled = false;
      }
    }

    async copyPsInstallCommand() {
      const cmd = this.el.aboutPsCmd.textContent;
      if (!cmd) return;
      try {
        await navigator.clipboard.writeText(cmd);
        this.el.btnCopyPsCmd.textContent = 'Copied!';
        setTimeout(() => { this.el.btnCopyPsCmd.textContent = 'Copy'; }, 1800);
      } catch (_) {
        const range = document.createRange();
        range.selectNodeContents(this.el.aboutPsCmd);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        this.el.btnCopyPsCmd.textContent = 'Selected';
        setTimeout(() => { this.el.btnCopyPsCmd.textContent = 'Copy'; }, 1800);
      }
    }

    /* ---------- Console & Utility Helpers ---------- */
    appendCommandEcho(text) {
      const div = document.createElement('div');
      div.className = 'log-entry log-cmd';
      div.textContent = `> ${text}`;
      this.el.consoleLog.appendChild(div);
      this.scrollLog();
    }

    appendSystemLog(text, tone = 'info') {
      const div = document.createElement('div');
      div.className = `log-entry log-system ${tone}`;
      div.textContent = text;
      this.el.consoleLog.appendChild(div);
      this.scrollLog();
    }

    clearLog() {
      this.el.consoleLog.innerHTML = '';
    }

    updateAutocomplete() {
      const val = this.el.commandInput.value;
      if (!val) {
        this.el.autocompleteGhost.textContent = '';
        return;
      }
      const lower = val.toLowerCase();
      const objNames = [
        ...(this.isCurrentRoomDark() ? [] : ((this.liveInfo && this.liveInfo.roomObjects) || []).map((o) => o.cmdName || o.name)),
        ...((this.liveInfo && this.liveInfo.inventory) || []).map((o) => o.cmdName || o.name),
        ...this.getRevealedInventoryChildren().map((e) => e.obj.cmdName || e.obj.name)
      ];
      const base = [
        'north', 'south', 'east', 'west', 'northeast', 'northwest', 'southeast', 'southwest',
        'up', 'down', 'look', this.resolveInventoryCommand(), 'examine ', 'take ', 'drop ', 'open ', 'close ',
        'read ', 'light ', 'turn on ', 'turn off ', 'score', 'save', 'restore', 'restart', 'verify', 'quit'
      ];
      const expanded = [
        ...base,
        ...objNames.map((n) => `take ${n}`),
        ...objNames.map((n) => `examine ${n}`),
        ...objNames.map((n) => `open ${n}`),
        ...objNames.map((n) => `drop ${n}`)
      ];
      const match = expanded.find((c) => c.startsWith(lower) && c !== lower);
      this.el.autocompleteGhost.textContent = match ? val + match.slice(val.length) : '';
    }

    shortLabel(str, max) {
      if (!str) return '';
      return str.length > max ? str.slice(0, max - 1).trim() + '…' : str;
    }

    _svgEl(tag, attrs = {}) {
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      return el;
    }

    scrollLog() {
      this.el.consoleLog.scrollTop = this.el.consoleLog.scrollHeight;
    }

    esc(s) {
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.zorkMapApp = new ZorkMapApp();
  });
})();
