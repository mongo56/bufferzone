// Video player: direct play or HLS from the server's converter (Plex or Jellyfin), track selection,
// styled subtitles, skip intro/credits, auto-play next episode, watch tracking.
(function () {
  const { h, fmtTime, fmtDuration, epCode, toast, pill, Subtitles, icon, PlayerStats } = window.Sofa;

  const QUALITY = [
    { id: 'direct', label: 'Direct Play (original file)', short: 'Direct' },
    { id: 'original', label: 'Original quality', short: 'Original' },
    { id: '20000', label: '20 Mbps · 1080p', short: '20 Mbps', bitrate: 20000, res: '1920x1080' },
    { id: '12000', label: '12 Mbps · 1080p', short: '12 Mbps', bitrate: 12000, res: '1920x1080' },
    { id: '8000', label: '8 Mbps · 1080p', short: '8 Mbps', bitrate: 8000, res: '1920x1080' },
    { id: '4000', label: '4 Mbps · 720p', short: '4 Mbps', bitrate: 4000, res: '1280x720' },
    { id: '2000', label: '2 Mbps · 720p', short: '2 Mbps', bitrate: 2000, res: '1280x720' },
    { id: '1000', label: '1 Mbps · 480p', short: '1 Mbps', bitrate: 1000, res: '720x480' }
  ];

  // On a TV, LG's player can draw a file's embedded text subtitles itself (luna://com.webos.media),
  // so those files play directly instead of being converted with the subtitles burned in.
  const NATIVE_SUBS = !!(sofa.tv && sofa.luna);
  // The same player also switches between a file's sound tracks, so a non-default track plays directly too.
  const NATIVE_AUDIO = NATIVE_SUBS;
  // LG's subtitle colours, by its index; sizes are 0 (small), 1 (default) and up.
  const LG_COLORS = { yellow: 0, red: 1, white: 2, green: 3, blue: 4, gray: 5 };
  function lgColor(hex) {
    const n = parseInt(String(hex || '#ffffff').slice(1), 16) || 0;
    const r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (d < 50) return max > 220 ? LG_COLORS.white : LG_COLORS.gray;
    const hue = max === r ? (60 * (g - b) / d + 360) % 360 : max === g ? 60 * (b - r) / d + 120 : 60 * (r - g) / d + 240;
    const near = [[0, 'red'], [60, 'yellow'], [120, 'green'], [240, 'blue'], [360, 'red']]
      .reduce((a, x) => Math.abs(x[0] - hue) < Math.abs(a[0] - hue) ? x : a);
    return LG_COLORS[near[1]];
  }
  const lgSize = (pct) => pct < 100 ? 0 : pct <= 120 ? 1 : pct <= 160 ? 2 : 3;

  // A TV's own player also plays MPEG-TS recordings.
  const DIRECT_CONTAINERS = ['mp4', 'm4v', 'mov', 'webm', 'mkv'].concat(sofa.tv ? ['mpegts', 'ts', 'm2ts'] : []);
  const DIRECT_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];
  // TVs (webOS) decode more audio than Chromium; ask the browser. On the desktop these all answer "".
  const probe = document.createElement('video');
  const canAudio = { ac3: 'audio/mp4; codecs="ac-3"', eac3: 'audio/mp4; codecs="ec-3"', dts: 'audio/mp4; codecs="dtsc"', dca: 'audio/mp4; codecs="dtsc"', truehd: 'audio/mp4; codecs="mlpa"' };
  for (const [codec, type] of Object.entries(canAudio)) if (probe.canPlayType(type)) DIRECT_AUDIO.push(codec);
  // Sound that the desktop app converts itself (local-audio.js), so the server sends only the original file.
  const LOCAL_AUDIO = ['eac3'];

  // Text subtitles that this app draws itself: a file next to the video, or one that the server takes out of the video (Jellyfin).
  const textFile = (s) => (s && Subtitles.isTextSub(s) && (s.key || s.extractKey)) || null;

  function canDecodeVideo(stream) {
    const c = String(stream?.codec || '').toLowerCase();
    if (/10/.test(String(stream?.profile || '')) && c === 'h264') return false; // Hi10P
    if (['h264', 'vp8', 'vp9', 'av1'].includes(c)) return true;
    if (c === 'hevc') return MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') || !!document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"');
    return false;
  }

  // A version of a title (an entry of Media) is 4K when Plex says so or its picture is wider or taller than 1080p.
  function is4k(media) {
    return String(media?.videoResolution || '').toLowerCase() === '4k' || (media?.width || 0) > 1920 || (media?.height || 0) > 1088;
  }
  // The index of the best version that is not 4K (widest, then highest bitrate); -1 when there is none.
  function bestNon4k(medias) {
    let best = -1;
    (medias || []).forEach((m, i) => {
      if (is4k(m)) return;
      const b = medias[best];
      if (best < 0 || (m.width || 0) > (b.width || 0) || ((m.width || 0) === (b.width || 0) && (m.bitrate || 0) > (b.bitrate || 0))) best = i;
    });
    return best;
  }
  const resLabel = (r) => r && (/^\d+$/.test(r) ? r + 'p' : String(r).toUpperCase());

  const uuid = () => crypto.randomUUID();
  const langOf = (s) => String(s?.languageCode || '').toLowerCase();

  // `tile` players (Multi-view) have no controls, keys or next-episode logic.
  class Player {
    constructor(app, root = document.getElementById('player'), { tile = false } = {}) {
      this.app = app;
      this.root = root;
      this.tile = tile;
      this.root.classList.add('vp');
      this.build();
    }

    get plex() { return this.app.plex; }   // the server's client: Plex or Jellyfin, same methods
    get tvBoost() { return sofa.tv && !this.tile && this.plex.canBoost ? (this.settings.audioBoost || 100) : 100; }
    get settings() { return this.app.settings; }
    get quality() { return this.qualityOverride || this.settings.quality; }

    // ---------- DOM ----------
    build() {
      const pbtn = (name, title, onclick) => h('button.p-btn', { title, onclick }, icon(name, { size: 20 }));
      // crossOrigin keeps direct-play media readable for Web Audio (volume boost); the main process adds the CORS header.
      // A TV has no such header, so there the server boosts the audio instead (hlsParams).
      this.video = h('video', { preload: 'auto', crossOrigin: sofa.tv ? undefined : 'anonymous' });
      this.subEl = h('div.subs');
      this.spinner = h('div.spinner');
      this.errorBox = h('div.player-error');
      this.skipBtn = h('button.skip-btn', { onclick: () => this.doSkip() });
      this.nextCard = h('div.next-card');
      this.titleEl = h('div.p-title');
      this.subTitleEl = h('div.p-sub');
      this.statusEl = h('span');
      this.techEl = h('span.p-tech');
      this.timeEl = h('span.p-time');
      this.seekFill = h('div.seek-fill');
      this.seekBuf = h('div.seek-buf');
      this.seekThumb = h('div.seek-thumb');
      // Time, chapter name and (when the server made them) a preview picture of the spot.
      this.seekHover = this.previewBox();
      this.markersEl = h('div.seek-markers');
      this.seek = h('div.seek', {
        onclick: (e) => this.seekTo(this.posFromEvent(e)),
        onfocus: () => this.updateUi(),
        onmousemove: (e) => this.showPreview(this.seekHover, this.posFromEvent(e))
      }, this.seekBuf, this.markersEl, this.seekFill, this.seekThumb, this.seekHover);
      this.playBtn = pbtn('pause', 'Play / Pause (Space)', () => this.togglePlay());
      this.volume = h('input.vol', {
        type: 'range', min: 0, max: 1, step: 0.05, value: 1,
        oninput: () => { this.video.volume = +this.volume.value; this.video.muted = false; }
      });
      this.muteBtn = pbtn('volume-2', 'Mute (M)', () => { this.video.muted = !this.video.muted; });
      this.boostEl = h('button.p-boost', { title: 'Volume boost', onclick: (e) => this.togglePop('tracks', e) });
      this.nextBtn = pbtn('skip-forward', 'Next episode (N)', () => this.playNext());
      this.qualBtn = h('button.p-chip', { title: 'Quality', onclick: (e) => this.togglePop('quality', e) });
      this.ccBtn = pbtn('captions', 'Audio and subtitles', (e) => this.togglePop('tracks', e));
      this.epsBtn = pbtn('list-video', 'Episodes', (e) => this.togglePop('episodes', e));
      this.chBtn = pbtn('list-ordered', sofa.tv ? 'Chapters (CH + / CH -)' : 'Chapters (Page Up / Page Down)', (e) => this.togglePop('chapters', e));
      this.fsBtn = pbtn('maximize', 'Fullscreen (F)', () => sofa.fullscreen());
      this.pop = h('div.p-pop');
      // Slim time bar while a held left/right skips with hidden controls (TV); not focusable.
      this.holdTime = h('div.hold-time');
      this.holdFill = h('div.hold-fill');
      this.holdPreview = this.previewBox();
      this.holdBar = h('div.hold-bar', this.holdTime, h('div.hold-line', this.holdPreview, h('div.hold-track', this.holdFill)));

      this.controls = h('div.p-controls',
        h('div.p-top',
          pbtn('arrow-left', 'Back (Esc)', () => this.exit()),
          h('div.p-titles', this.titleEl, this.subTitleEl),
          h('div.p-status', this.statusEl, this.techEl)
        ),
        h('div.p-bottom',
          this.seek,
          h('div.p-row',
            this.playBtn,
            pbtn('rotate-ccw', 'Back (←)', () => this.seekBy(-this.skipBack)),
            pbtn('rotate-cw', 'Forward (→)', () => this.seekBy(this.skipForward)),
            this.nextBtn,
            this.muteBtn,
            this.volume,
            this.boostEl,
            this.timeEl,
            h('div.spacer'),
            this.qualBtn, this.ccBtn, this.chBtn, this.epsBtn,
            sofa.tv ? null : pbtn('picture-in-picture-2', 'Picture in picture', () => this.togglePip()),
            this.fsBtn
          )
        )
      );

      this.root.append(this.video, this.subEl, this.spinner, this.errorBox, this.skipBtn, this.nextCard, this.controls, this.pop, this.holdBar);
      this.overlay = new Subtitles.SubtitleOverlay(this.subEl, () => this.time());
      this.stats = new PlayerStats(this);

      const v = this.video;
      v.addEventListener('timeupdate', () => this.onTick());
      v.addEventListener('play', () => { this.updateUi(); this.report('playing'); });
      v.addEventListener('pause', () => { this.updateUi(); this.report('paused'); });
      v.addEventListener('waiting', () => { this.spinner.classList.add('on'); this.stats.stallBegin(); });
      v.addEventListener('playing', () => { this.spinner.classList.remove('on'); this.stats.stallEnd(); });
      v.addEventListener('canplay', () => this.spinner.classList.remove('on'));
      v.addEventListener('ended', () => this.onEnded());
      v.addEventListener('error', () => this.onVideoError());
      v.addEventListener('volumechange', () => this.updateUi());
      if (this.tile) return;
      v.addEventListener('click', () => (this.pop.classList.contains('on') ? this.closePop() : this.togglePlay()));
      v.addEventListener('dblclick', () => sofa.fullscreen());

      this.root.addEventListener('mousemove', () => this.poke());
      document.addEventListener('keydown', (e) => this.onKey(e));
      document.addEventListener('keyup', (e) => { if (this.hold && e.key === this.hold.key) this.endHold(); });
      document.addEventListener('click', (e) => {
        if (!this.pop.contains(e.target) && !e.target.closest('[data-pop]')) this.closePop();
      });
      window.addEventListener('resize', () => {
        const fs = window.innerHeight === screen.height && window.innerWidth === screen.width;
        this.fsBtn.replaceChildren(icon(fs ? 'minimize' : 'maximize', { size: 20 }));
      });
    }

    // ---------- lifecycle ----------
    // opts.audioId / opts.subId / opts.quality preset the tracks and quality for this playback only.
    async play(item, { startAt = 0, audioId, subId, quality } = {}) {
      this.stopInternal();
      this.preset = { audioId, subId };
      this.qualityOverride = quality || null;
      if (!this.tile) {
        this.root.classList.add('on');
        document.body.classList.add('playing');
      }
      this.errorBox.classList.remove('on');
      this.stopped = false;
      this.stopCheck = false;
      this.spinner.classList.add('on');
      this.nextCard.classList.remove('on');
      this.skipBtn.classList.remove('on');
      this.overlay.applyStyle(this.settings);
      this.overlay.clear();
      this.overlay.start();
      this.poke();
      this.stats.reset();
      if (this.settings.debugOverlay) this.stats.on(); else this.stats.off();

      try {
        const meta = await this.plex.metadata(item.ratingKey);
        this.meta = meta;
        this.useVersion(0);
        this.versionNote = !this.tile;
        this.duration = (meta.duration || this.media.duration || 0) / 1000;
        this.markers = (meta.Marker || []).map(m => ({ type: m.type, start: m.startTimeOffset / 1000, end: m.endTimeOffset / 1000, final: !!m.final }));
        this.chapters = (meta.Chapter || [])
          .map((c, i) => ({ title: c.tag || `Chapter ${i + 1}`, start: (c.startTimeOffset || 0) / 1000, end: (c.endTimeOffset || 0) / 1000, thumb: c.thumb }))
          .sort((a, b) => a.start - b.start);
        if (this.chapters.length < 2) this.chapters = [];
        this.playbackId = uuid();
        this.scrobbled = false;
        this.skipped = new Set();
        this.nextEp = undefined;
        this.nextCancelled = false;
        this.isEpisode = meta.type === 'episode';
        this.titleEl.textContent = this.isEpisode ? meta.grandparentTitle : meta.title;
        this.subTitleEl.textContent = this.isEpisode ? `${epCode(meta)} · ${meta.title}` : [meta.year, meta.duration && fmtDuration(meta.duration)].filter(Boolean).join(' · ');
        this.pickTracks();
        if (this.preset.audioId != null) this.audioId = this.preset.audioId;
        if (this.preset.subId !== undefined) this.subId = this.preset.subId;
        this.drawMarkers();
        this.leaves = null;
        if (this.isEpisode) this.findNext();
        this.nextBtn.style.display = this.isEpisode ? '' : 'none';
        this.epsBtn.style.display = this.isEpisode ? '' : 'none';
        this.chBtn.style.display = this.chapters.length ? '' : 'none';
        this.app.onPlayerStart?.(this);
        await this.load(startAt, { paused: false });
      } catch (err) {
        this.fail(err);
      }
    }

    // Use version `i` of the title (its file, its tracks and the header line).
    useVersion(i) {
      this.versionIndex = i;
      this.media = this.meta.Media[i];
      this.part = this.media.Part[0];
      const streams = this.part.Stream || [];
      this.audioStreams = streams.filter(s => s.streamType === 2);
      this.subStreams = streams.filter(s => s.streamType === 3);
      this.videoStream = streams.find(s => s.streamType === 1);
      this.previewState = /\bsd\b/.test(String(this.part.indexes || '')) ? 'unknown' : 'none';
      const m = this.media;
      this.techEl.textContent = [
        resLabel(m.videoResolution),
        String(m.videoCodec || '').toUpperCase(),
        m.bitrate && `${(m.bitrate / 1000).toFixed(1)} Mbps`
      ].filter(Boolean).join(' · ');
    }

    // Switch to version `i` and keep the chosen audio and subtitle (same language) on its tracks.
    switchVersion(i) {
      if (i === this.versionIndex) return;
      const oldAudio = this.audio, oldSub = this.sub;
      this.useVersion(i);
      const lang = langOf(oldAudio);
      const audio = oldAudio && (this.audioStreams.find(a => langOf(a) === lang && a.codec === oldAudio.codec) || this.audioStreams.find(a => langOf(a) === lang));
      this.pickTracks();
      if (audio) this.audioId = audio.id;
      if (!oldSub) { this.subId = null; return; }
      const same = this.subStreams.filter(x => langOf(x) === langOf(oldSub) && !!x.forced === !!oldSub.forced)
        .sort((a, b) => (Subtitles.isTextSub(b) ? 1 : 0) - (Subtitles.isTextSub(a) ? 1 : 0));
      this.subId = (same[0] || this.bestSub(langOf(oldSub), !!oldSub.forced))?.id ?? null;
    }

    // A server may refuse to convert 4K: convert the best version that is not 4K instead.
    // Direct Play keeps the 4K version when this device can play it.
    chooseVersion() {
      const medias = this.meta.Media || [];
      const from = this.versionIndex;
      const alt = is4k(medias[0]) ? bestNon4k(medias) : -1;
      let want = 0, reason = alt < 0 ? 'first version' : 'conversion of a 4K version';
      if (alt >= 0) {
        if (this.quality === 'direct' && !this.forceHls) {
          this.switchVersion(0);
          if (this.canDirectPlay() === true || this.canLocalAudio()) reason = 'direct play'; else want = alt;
        } else want = alt;
      }
      this.switchVersion(want);
      if (want === from) return;
      const m = this.media;
      sofa.log('version', { index: want, resolution: m.videoResolution, width: m.width, reason });
      if (want !== 0 && this.versionNote) {
        this.versionNote = false;
        toast(`Playing the ${resLabel(m.videoResolution) || 'smaller'} version of this title.`);
      }
    }

    // The same sound in a format that this device plays, when it cannot play `a` (for example AC3 next to DTS),
    // so the file plays directly. Only surround sound in the same known language: a stereo or mono track next to
    // the main one is often a commentary, and its title does not always say so.
    playableTwin(a) {
      const plays = (x) => DIRECT_AUDIO.includes(String(x.codec).toLowerCase());
      if (!a || plays(a) || this.quality !== 'direct' || !langOf(a) || (a.channels || 0) <= 2) return null;
      const def = this.audioStreams.find(x => x.default) || this.audioStreams[0];
      const twin = this.audioStreams.find(x => x !== a && plays(x) && langOf(x) === langOf(a) && (x.channels || 0) >= Math.min(a.channels, 6) &&
        !/comment|descri|\bAD\b/i.test(`${x.title || ''} ${x.displayTitle || ''}`) &&
        (x === def || this.canNativeAudio()));   // only a TV switches to a track that is not the default one
      if (twin) sofa.log('audio: playable track instead of', a.codec, { from: a.id, to: twin.id, codec: twin.codec });
      return twin || null;
    }

    pickTracks() {
      const s = this.settings;
      const pref = (this.isEpisode && s.seriesPrefs[this.meta.grandparentRatingKey]) || {};
      const audioLang = pref.audioLang || s.audioLang;
      const audio =
        this.audioStreams.find(a => langOf(a) === audioLang) ||
        this.audioStreams.find(a => a.selected) ||
        this.audioStreams[0];
      this.audioId = (this.playableTwin(audio) || audio)?.id ?? null;

      let sub = null;
      if (pref.subtitleLang === 'off') sub = null;
      else if (pref.subtitleLang) sub = this.bestSub(pref.subtitleLang, false);
      else if (s.subtitleMode === 'always') sub = this.bestSub(s.subtitleLang, false);
      else if (s.subtitleMode === 'auto') {
        // Show subtitles when the audio is not in the subtitle language; else only forced ones.
        sub = langOf(audio) && langOf(audio) !== s.subtitleLang
          ? this.bestSub(s.subtitleLang, false)
          : this.bestSub(s.subtitleLang, true);
      }
      this.subId = sub?.id ?? null;
    }

    bestSub(lang, forcedOnly) {
      const list = this.subStreams.filter(x => langOf(x) === lang && (!forcedOnly || x.forced));
      // Prefer full (not forced), text over image, external over embedded.
      const score = (x) => (forcedOnly ? 0 : x.forced ? -4 : 0) + (Subtitles.isTextSub(x) ? 2 : 0) + (x.key ? 1 : 0);
      return list.sort((a, b) => score(b) - score(a))[0] || null;
    }

    get audio() { return this.audioStreams.find(a => a.id === this.audioId); }
    get sub() { return this.subStreams.find(x => x.id === this.subId); }

    canDirectPlay() {
      const container = String(this.media.container || '').toLowerCase();
      const def = this.audioStreams.find(a => a.default) || this.audioStreams[0];
      const audio = this.audio;
      if (this.tvBoost > 100) return 'volume boost';
      if (!DIRECT_CONTAINERS.includes(container)) return 'container ' + container;
      if (!canDecodeVideo(this.videoStream)) return 'video codec ' + this.videoStream?.codec;
      if (audio && def && audio.id !== def.id && !this.canNativeAudio()) return 'non-default audio track';
      if (audio && !DIRECT_AUDIO.includes(String(audio.codec).toLowerCase())) return 'audio codec ' + audio.codec;
      const sub = this.sub;
      if (sub && !textFile(sub) && !this.canNativeSub(sub)) return 'embedded or image subtitles';
      return true;
    }

    // Direct Play with the sound converted on this computer (desktop only): the video must be playable here,
    // the sound one that Chromium cannot decode, and the subtitles none or an external text file.
    canLocalAudio() {
      if (!sofa.localAudio || this.tile) return false;
      if (this.tvBoost > 100) return false;
      if (!canDecodeVideo(this.videoStream)) return false;
      const audio = this.audio;
      if (!audio || !LOCAL_AUDIO.includes(String(audio.codec).toLowerCase())) return false;
      const sub = this.sub;
      return !sub || !!textFile(sub);
    }

    // LG's player switches the sound track of a file that plays directly (a TV, not a Multi-view tile, and it worked before).
    canNativeAudio() {
      return NATIVE_AUDIO && !this.tile && !this.noNativeAudio;
    }

    // Embedded text subtitle that LG's player can draw (a TV, not a Multi-view tile, and it worked before).
    canNativeSub(s) {
      return NATIVE_SUBS && !this.tile && !this.noNativeSubs && !!s && !s.key && Subtitles.isTextSub(s);
    }

    // `paused` keeps the video paused after the reload; by default it is the state before the reload
    // (read before destroyStream(), which resets it), so a paused video stays paused.
    async load(startAt, { paused = this.video.paused } = {}) {
      this.destroyStream();
      this.overlay.clear();

      this.subMode = 'none';
      this.chooseVersion();
      // Tell the server which tracks we want; the transcoder uses this selection.
      try {
        await this.plex.selectStreams(this.part.id, { audioStreamID: this.audioId ?? undefined, subtitleStreamID: this.subId ?? 0 });
      } catch (e) { sofa.log('selectStreams failed', String(e)); }

      const q = this.quality;
      const direct = q === 'direct' && !this.forceHls ? this.canDirectPlay() : this.forceHls ? 'direct play failed' : 'quality setting';
      this.convertReason = direct === true ? null : direct;
      const local = direct !== true && q === 'direct' && !this.forceHls && this.canLocalAudio();
      const sub = this.sub;

      if (direct === true) {
        this.mode = 'direct';
        // Until the video is at its start position, time() gives that position, so an early report does not reset it.
        this.offset = startAt || 0;
        this.video.src = this.plex.fileUrl(this.media, this.part);
        this.video.addEventListener('loadedmetadata', () => { if (startAt) this.video.currentTime = startAt; this.offset = 0; }, { once: true });
        if (this.canNativeSub(sub)) this.video.addEventListener('loadedmetadata', () => this.setNativeSub(sub), { once: true });
        const def = this.audioStreams.find(a => a.default) || this.audioStreams[0];
        const audio = this.audio;
        if (audio && def && audio.id !== def.id) this.video.addEventListener('loadedmetadata', () => this.setNativeAudio(audio), { once: true });
        this.watchdog = setTimeout(() => {
          if (this.mode === 'direct' && this.video.readyState < 2) this.fallbackToHls('direct play timed out');
        }, 20000);
      } else if (local) {
        this.mode = 'local';
        this.subMode = 'none';
        try {
          await this.startLocal(startAt);
        } catch (e) {
          return this.fallbackToHls(`local audio failed: ${e?.message || e}`, paused);
        }
        this.watchdog = setTimeout(() => {
          if (this.mode === 'local' && this.video.readyState < 2) this.fallbackToHls('local audio timed out');
        }, 20000);
        sofa.log('local audio', { reason: direct, codec: this.audio?.codec, quality: q });
      } else {
        this.mode = 'hls';
        let subMode = 'none';
        if (sub && !(textFile(sub) && !this.burnSubs)) subMode = Subtitles.isTextSub(sub) && !this.burnSubs ? 'auto' : 'burn';
        this.subMode = subMode;
        await this.startHls(startAt, subMode);
        if (this.stopped) return;
        sofa.log('hls', { reason: direct, quality: q, subMode });
      }

      if (textFile(sub) && this.subMode !== 'burn' && !(this.mode === 'direct' && this.canNativeSub(sub))) this.loadExternalSub(sub);
      this.statusEl.replaceChildren(this.mode === 'direct' ? pill('Direct Play', 'ok') : this.mode === 'local' ? pill('Direct Play · sound converted here', 'ok') : pill('Converted'));
      // Multi-view tiles stay unmuted at volume 0: Chromium pauses muted media in a hidden window.
      this.video.volume = this.tile ? (this.tileVolume ?? 0) : (this.settings.volume ?? 1);
      this.volume.value = this.video.volume;
      this.applyBoost();
      if (!paused) this.video.play().catch(() => {});
      this.startTimers();
      this.updateUi();
    }

    hlsParams(offset, subMode) {
      const q = QUALITY.find(x => x.id === this.quality) || QUALITY[1];
      const boost = this.tvBoost;
      const p = {
        hasMDE: 1,
        path: `/library/metadata/${this.meta.ratingKey}`,
        mediaIndex: this.versionIndex || 0, partIndex: 0,
        protocol: 'hls', fastSeek: 1, copyts: 1,
        directPlay: 0, directStream: 1, directStreamAudio: boost > 100 ? 0 : 1,
        offset: Math.floor(offset),
        session: this.transcodeSession,
        subtitles: subMode, subtitleSize: 100,
        audioBoost: boost, mediaBufferSize: 102400,
        location: this.plex.server.local ? 'lan' : 'wan',
        autoAdjustQuality: 0,
        videoQuality: 100
      };
      if (q.bitrate) Object.assign(p, { maxVideoBitrate: q.bitrate, videoResolution: q.res });
      return { ...p, ...this.plex.clientParams(this.plex.server.token), 'X-Plex-Session-Identifier': this.playbackId };
    }

    async startHls(offset, subMode) {
      this.transcodeSession = uuid();
      this.offset = Math.floor(offset);
      if (this.plex.startConvert) {
        // No progress reports until the server gave this stream its session id.
        this.converting = true;
        let url;
        try { url = await this.convertUrl(subMode); } finally { this.converting = false; }
        return this.attachHls(url, subMode);
      }
      const params = this.hlsParams(this.offset, subMode);

      let decision = null;
      try {
        decision = await this.plex.get('/video/:/transcode/universal/decision', params);
        const s = (decision?.Metadata?.[0]?.Media?.[0]?.Part?.[0]?.Stream) || [];
        sofa.log('decision', {
          general: decision?.generalDecisionText, transcode: decision?.transcodeDecisionText,
          streams: s.map(x => ({ t: x.streamType, codec: x.codec, decision: x.decision, location: x.location }))
        });
        this.decisionSub = s.find(x => x.streamType === 3) || null;
      } catch (e) {
        sofa.log('decision failed', String(e));
      }
      const stop = this.plex.termination(decision);
      if (stop) return this.serverStopped(stop, 'decision');
      // Embedded text subtitles come as a separate file only when Plex chooses "sidecar".
      // With any other delivery that request never answers, so burn them into the video at once instead of waiting.
      if (subMode === 'auto' && this.decisionSub && this.decisionSub.location !== 'sidecar') {
        sofa.log('subtitles not available as a file, burning them in', { location: this.decisionSub.location });
        this.burnSubs = true;
        this.subMode = 'burn';
        return this.startHls(offset, 'burn');
      }

      this.attachHls(this.plex.url('/video/:/transcode/universal/start.m3u8', params), subMode);
      if (subMode === 'auto') this.loadSidecarSub(params);
    }

    // Jellyfin: one request gives the address and the session of the converted stream.
    // Null when the user left or changed something while the server answered.
    async convertUrl(subMode) {
      const mine = this.transcodeSession;
      const q = QUALITY.find(x => x.id === this.quality) || QUALITY[1];
      const r = await this.plex.startConvert({
        meta: this.meta, media: this.media, audioId: this.audioId, subId: subMode === 'burn' ? this.subId : null,
        offset: this.offset, bitrate: q.bitrate, res: q.res
      });
      if (this.stopped || !this.meta || this.transcodeSession !== mine) return null;
      this.transcodeSession = r.session;
      return r.url;
    }

    attachHls(url, subMode) {
      if (!url) return;
      // webOS: the TV's own player loads HLS outside the browser, so the server's CORS rules do not apply.
      if (sofa.nativeHls && this.video.canPlayType('application/vnd.apple.mpegurl')) {
        this.nativeHls = true;
        this.video.src = url;
        this.video.addEventListener('loadedmetadata', () => { if (this.offset) this.video.currentTime = this.offset; }, { once: true });
        return;
      }
      if (!window.Hls || !Hls.isSupported()) throw new Error('HLS playback is not available.');
      // With copyts=1 Plex lists the whole file in the playlist and keeps absolute timestamps;
      // segments before the offset are empty, so playback must start at the offset.
      const hls = new Hls({ maxBufferLength: 60, backBufferLength: 60, enableWebVTT: true, renderTextTracksNatively: false, startPosition: this.offset });
      this.hls = hls;
      this.stats.attach(hls);
      this.hlsRecovered = false;
      hls.on(Hls.Events.ERROR, (_e, data) => this.onHlsError(data));
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_e, d) => {
        if (subMode === 'auto' && d.subtitleTracks.length) { hls.subtitleTrack = 0; hls.subtitleDisplay = false; }
      });
      hls.on(Hls.Events.CUES_PARSED, (_e, d) => this.addLiveCues(d.cues));
      hls.loadSource(url);
      hls.attachMedia(this.video);
    }

    // Direct Play with the sound converted here: the main process reads the original file from the server,
    // copies the video, converts the sound to AAC and serves the result on 127.0.0.1. Media time stays absolute.
    async startLocal(t) {
      this.offset = Math.floor(t);
      const r = await sofa.localStart({
        url: this.plex.fileUrl(this.media, this.part),
        offset: this.offset,
        audioIndex: this.audio?.index,
        channels: this.audio?.channels
      });
      this.localId = r.id;
      this.video.src = r.url;
    }

    // Embedded text subtitles: ask the transcoder for them as a separate file.
    // If that does not work, restart the stream with the subtitles burned into the video.
    async loadSidecarSub(params) {
      const myId = this.transcodeSession;
      await new Promise(r => setTimeout(r, 1500));
      if (myId !== this.transcodeSession) return;
      if (this.liveCueCount) return; // subtitles arrived inside the HLS stream
      let cues = [];
      try {
        const text = await this.plex.getText('/video/:/transcode/universal/subtitles', { ...params, offset: 0 });
        cues = Subtitles.parse(text);
        sofa.log('sidecar subs', { cues: cues.length, head: text.slice(0, 80) });
      } catch (e) { sofa.log('sidecar subs failed', String(e)); }
      if (myId !== this.transcodeSession) return;
      if (cues.length) { this.overlay.setCues(cues); return; }
      if (this.liveCueCount) return;
      sofa.log('falling back to burned subtitles');
      this.burnSubs = true;
      this.load(this.time());
    }

    addLiveCues(cues) {
      if (!cues || !cues.length) return;
      this.liveCueCount = (this.liveCueCount || 0) + cues.length;
      // Stream timestamps are absolute (copyts=1), so cue times are too.
      const extra = cues.map(c => ({ start: c.startTime, end: c.endTime, html: Subtitles.parse(`1\n00:00:00,000 --> 00:00:01,000\n${c.text}\n`)[0]?.html || '' }));
      const merged = this.overlay.cues.concat(extra).sort((a, b) => a.start - b.start);
      this.overlay.setCues(merged);
    }

    async loadExternalSub(sub) {
      const id = this.playbackId, version = this.versionIndex;
      const mine = () => this.meta && this.playbackId === id && this.versionIndex === version && this.subId === sub.id;
      // The server reads the whole video file the first time it takes a subtitle out of it.
      const slow = !sub.key && setTimeout(() => { if (mine()) toast('The server is reading the subtitles from the file. They appear in a moment.', 6000); }, 3000);
      try {
        const text = await this.plex.getText(textFile(sub), { encoding: 'utf-8' });
        if (!mine()) return;
        const cues = Subtitles.parse(text);
        this.overlay.setCues(cues);
        sofa.log('external subs', { codec: sub.codec, cues: cues.length });
        if (!cues.length) toast('Could not read this subtitle file.');
      } catch (e) {
        sofa.log('external subs failed', String(e));
        if (!mine()) return;
        // No file from the server: draw them into the picture instead.
        if (!sub.key && !this.burnSubs) { this.burnSubs = true; this.forceHls = true; return this.load(this.time()); }
        toast('Could not load subtitles.');
      } finally { clearTimeout(slow); }
    }

    onHlsError(data) {
      sofa.log('hls error', { type: data.type, details: data.details, fatal: data.fatal, code: data.response?.code, sn: data.frag?.sn, reason: data.reason, error: String(data.error?.message || '') });
      const code = data.response?.code;
      this.stats.error([data.details, code && `HTTP ${code}`, data.frag?.sn != null && `segment #${data.frag.sn}`, data.fatal && 'fatal'].filter(Boolean).join(' · '), code);
      if (!data.fatal) return;
      if (this.stopped) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !this.hlsRecovered) {
        this.hlsRecovered = true;
        this.hls.recoverMediaError();
        return;
      }
      // A 404 means the server ended the session (e.g. a long pause or a network break, or the owner stopped it).
      // First ask the server with one timeline report: when its answer has a stop, show it and do not restart.
      // Else start a new session at the same position; at most twice per minute, so a real error still shows.
      if (data.response?.code === 404 && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        if (this.stopCheck) return;
        const now = Date.now();
        this.restarts = (this.restarts || []).filter(t => now - t < 60000);
        if (this.restarts.length < 2) {
          this.restarts.push(now);
          const id = this.playbackId, session = this.transcodeSession;
          this.stopCheck = true;
          Promise.resolve(this.report(this.video.paused ? 'paused' : 'playing', { timeout: 5000, from: '404' })).then((stop) => {
            this.stopCheck = false;
            if (stop || this.stopped || !this.meta || id !== this.playbackId || session !== this.transcodeSession) return;
            this.stats.restart();
            sofa.log('hls session gone, restarting at', Math.round(this.time()));
            this.seekTo(this.time() + 0.01, { restart: true });
          });
          return;
        }
      }
      // A segment the transcoder sent without media ("Found no media") stays broken in this session.
      // Start a new session at the same position; if the same segment breaks again, start just after it.
      // Shares the restart limit with the 404 case above.
      if (data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR) {
        const now = Date.now();
        this.restarts = (this.restarts || []).filter(t => now - t < 60000);
        if (this.restarts.length < 2) {
          this.restarts.push(now);
          this.stats.restart();
          const f = data.frag;
          const again = f && this.parseRestartAt != null && Math.abs(this.parseRestartAt - f.start) < 0.5;
          const t = again ? f.end + 0.1 : this.time() + 0.01;
          this.parseRestartAt = f ? f.start : null;
          sofa.log('hls parse error, restarting at', Math.round(t), { sn: f?.sn, start: f?.start, end: f?.end, skip: !!again });
          return this.seekTo(t, { restart: true });
        }
      }
      if (data.response?.code === 400 || data.response?.code === 403) {
        this.fail(new Error('The server refused the stream. Its owner may not allow conversion (transcoding) for your user. Try "Direct Play" in Quality.'));
      } else {
        this.fail(new Error(`Stream error: ${data.details}`));
      }
    }

    onVideoError() {
      const err = this.video.error;
      if (!err || !this.meta) return;
      if (this.mode === 'direct') return this.fallbackToHls(`direct play error ${err.code}`);
      if (this.mode === 'local') return this.fallbackToHls(`local audio error ${err.code}${err.message ? `: ${err.message}` : ''}`);
      const text = `video error ${err.code}${err.message ? `: ${err.message}` : ''}`;
      // The TV player gives no HTTP code; the 404 below only selects the restart, so the stats keep the video error.
      if (this.nativeHls) { this.onHlsError({ type: 'networkError', details: `video error ${err.code}`, fatal: true, response: { code: 404 } }); return this.stats.error(text); }
      this.stats.error(text);
      if (!this.hls) this.fail(new Error(`Video error ${err.code}: ${err.message || ''}`));
    }

    fallbackToHls(reason, paused) {
      sofa.log('fallback to hls:', reason);
      this.stats.error(`fallback to converted: ${reason}`);
      toast('This file cannot play directly. Switching to a converted stream.');
      const t = this.time();
      this.forceHls = true;
      this.load(t, { paused });
    }

    fail(err, title = 'Playback failed') {
      sofa.log('player error', String(err?.message || err));
      this.stats.error(`playback failed: ${err?.message || err}`);
      this.spinner.classList.remove('on');
      this.errorBox.replaceChildren(
        h('div.err-title', title),
        h('div.err-msg', err?.message || String(err)),
        h('button.btn', { onclick: () => this.exit() }, 'Back')
      );
      this.errorBox.classList.add('on');
    }

    // The server owner stopped this stream on purpose: end it, stop the timers and show the server's reason.
    // No restart follows; the next video starts clean (play() resets `stopped`).
    serverStopped(stop, from) {
      if (this.stopped || !this.meta) return;
      this.stopped = true;
      const text = stop.text || 'The server stopped this stream.';
      sofa.log('server stopped the stream', { from, code: stop.code, text: stop.text });
      this.stats.error(`server stopped: ${text}`);
      clearInterval(this.timer);
      this.timer = null;
      this.destroyStream();
      this.fail(new Error(text), 'Stopped by the server');
    }

    // LG's id for the media pipeline that plays our <video> (needed for luna://com.webos.media calls).
    async lgMediaId() {
      if (this.video.mediaId) return this.video.mediaId;
      const r = await sofa.luna('luna://com.webos.media/getActivePipelines', {});
      const mine = (Array.isArray(r) ? r : []).filter(p => p.type === 'media' && String(p.uri || '').includes(this.part.key));
      mine.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      return mine[0]?.id || null;
    }

    // Show an embedded subtitle with LG's player (null hides it). If the TV refuses, burn it in instead.
    async setNativeSub(sub) {
      const src = this.video.src;
      const id = this.nativeMediaId || (this.nativeMediaId = await this.lgMediaId());
      if (this.video.src !== src) return;
      const call = (method, p) => id ? sofa.luna('luna://com.webos.media/' + method, { mediaId: id, ...p }) : Promise.resolve({ returnValue: false, errorText: 'no media id' });
      let res;
      if (!sub) res = [await call('setSubtitleEnable', { enable: false })];
      else {
        // LG numbers the file's subtitle tracks in file order.
        const index = this.subStreams.filter(s => !s.key).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).indexOf(sub);
        const s = this.settings;
        res = [
          await call('selectTrack', { type: 'text', index }),
          await call('setSubtitleEnable', { enable: true }),
          await call('setSubtitleColor', { color: lgColor(s.subtitleColor) }),
          await call('setSubtitleFontSize', { fontSize: lgSize(s.subtitleSize || 100) })
        ];
      }
      const bad = res.find(r => r.returnValue === false);
      sofa.log('native subtitles', { mediaId: id, sub: sub?.id ?? null, ok: !bad, error: bad?.errorText });
      if (bad && sub && this.video.src === src) {
        this.noNativeSubs = true;
        this.load(this.time());
      }
    }

    // Play another sound track of the file with LG's player. If the TV refuses, the server converts instead.
    async setNativeAudio(a) {
      const src = this.video.src;
      // LG numbers the file's sound tracks in file order.
      const index = this.audioStreams.slice().sort((x, y) => (x.index ?? 0) - (y.index ?? 0)).indexOf(a);
      const id = this.nativeMediaId || (this.nativeMediaId = await this.lgMediaId());
      if (this.video.src !== src) return;
      let r = id ? await sofa.luna('luna://com.webos.media/selectTrack', { mediaId: id, type: 'audio', index }) : { returnValue: false, errorText: 'no media id' };
      let how = 'luna';
      // Fallback: the browser's own track list, when it lists the same tracks.
      const tracks = this.video.audioTracks;
      if (r.returnValue === false && tracks && tracks.length === this.audioStreams.length) {
        for (let i = 0; i < tracks.length; i++) tracks[i].enabled = i === index;
        r = { returnValue: true };
        how = 'audioTracks';
      }
      sofa.log('native audio', { mediaId: id, audio: a.id, index, how, ok: r.returnValue !== false, error: r.errorText });
      if (r.returnValue === false && this.video.src === src) {
        this.noNativeAudio = true;
        this.load(this.time());
      }
    }

    destroyStream() {
      this.nativeMediaId = null;
      clearTimeout(this.watchdog);
      if (this.hls || this.nativeHls) {
        if (this.hls) this.hls.destroy();
        this.hls = null;
        this.nativeHls = false;
        this.stopTranscode();
      }
      if (this.localId) {
        sofa.localStop(this.localId);
        this.localId = null;
      }
      this.liveCueCount = 0;
      this.video.removeAttribute('src');
      this.video.load();
    }

    stopTranscode() {
      if (!this.transcodeSession || !this.plex.server) return;
      this.plex.stopConvert(this.transcodeSession);
    }

    stopInternal() {
      if (this.meta) this.report('stopped');
      clearInterval(this.timer);
      this.destroyStream();
      // Pending async work (e.g. loadSidecarSub) compares session ids; clearing it makes that work stop.
      this.transcodeSession = null;
      this.overlay?.stop();
      clearTimeout(this.holdTimer);
      clearTimeout(this.holdBarTimer);
      this.hold = null;
      this.holdTarget = null;
      this.holdBar.classList.remove('on');
      this.forceHls = false;
      this.burnSubs = false;
    }

    // Settings → Subtitle style; Back from there returns to this video at the same spot.
    openSubtitleStyle() {
      const resume = { item: this.meta, opts: { startAt: this.time(), audioId: this.audioId, subId: this.subId, quality: this.qualityOverride || undefined } };
      this.exit();
      this.app.go('settings', { page: 'style' });
      this.app.resumeAfter = resume;
    }

    exit() {
      const meta = this.meta;
      this.closePop();
      this.stats.off();
      this.stopInternal();
      this.meta = null;
      if (this.tile) return;
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
      this.root.classList.remove('on');
      document.body.classList.remove('playing');
      sofa.fullscreen(false);
      this.app.onPlayerExit(meta);
    }

    // ---------- time & seeking ----------
    // Media time is absolute in all modes; before a stream is at its start position, report that position.
    time() { return this.video.currentTime || this.offset || 0; }

    posFromEvent(e) {
      const r = this.seek.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * this.duration;
    }

    seekBy(sec) { this.seekTo(this.time() + sec); }

    // Left/right keys: a press skips the step from the settings; a held key skips again at most every 0.2 s,
    // ×2 after 2 s, ×4 after 4 s, ×8 after 6 s. A converted stream restarts at each seek, so there the
    // target waits in holdTarget and the seek happens once, at the release (keyup, or 1 s without a keydown).
    holdSkip(e, dir) {
      const now = e.timeStamp, h = this.hold;
      const base = dir > 0 ? this.skipForward : this.skipBack;
      let step = base, repeat = false;
      if (!h || h.key !== e.key || now - h.last > 1000) {
        this.hold = { key: e.key, down: now, last: now, step: now };
      } else {
        h.last = now;
        if (now - h.step >= 200) {
          h.step = now;
          const held = now - h.down;
          step = base * (held < 2000 ? 1 : held < 4000 ? 2 : held < 6000 ? 4 : 8);
          repeat = true;
        } else step = 0;
      }
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => this.endHold(), 1000);
      if (!step) return;
      const t = Math.max(0, Math.min(this.duration - 1, (this.holdTarget ?? this.time()) + dir * step));
      if (this.mode === 'hls' || this.mode === 'local') this.holdTarget = t; else this.seekTo(t);
      // A TV keeps the controls hidden while seeking; the slim bar shows where a hold is.
      if (repeat) this.flashHoldBar(t);
      this.updateUi();
    }

    // Returns whether a waiting target was sought; `play` also starts a paused video there.
    endHold({ play = false } = {}) {
      clearTimeout(this.holdTimer);
      this.hold = null;
      if (this.holdTarget == null) return false;
      const t = this.holdTarget;
      this.holdTarget = null;
      this.seekTo(t, { play });
      this.updateUi();
      return true;
    }

    get skipBack() { return this.settings.skipBack || 10; }
    get skipForward() { return this.settings.skipForward || 30; }

    // `restart` starts a new transcode session even when `t` is already buffered.
    // A paused video stays paused unless `play` is set.
    seekTo(t, { restart = false, play = false } = {}) {
      t = Math.max(0, Math.min(this.duration - 1, t));
      const jump = () => { this.video.currentTime = t; if (play) this.video.play().catch(() => {}); };
      if (this.mode === 'direct') { this.offset = 0; return jump(); }
      // Jellyfin's converted stream lists the whole file: the server converts from any spot that the player asks for.
      if (this.mode === 'hls' && this.plex.absoluteHls && !restart && this.video.readyState > 0) { this.offset = 0; this.stats.expectWait(); return jump(); }
      const b = this.video.buffered;
      // A local stream has no byte ranges, so Chromium seeks only to its start: each seek starts a new converter.
      for (let i = 0; !restart && this.mode !== 'local' && i < b.length; i++) {
        if (t >= b.start(i) && t <= b.end(i)) return jump();
      }
      // Outside the buffer: restart the transcode (or the local converter) at the new position.
      // A paused video stays paused; read it first, because destroyStream() resets `paused` to true.
      const paused = this.video.paused && !play;
      this.spinner.classList.add('on');
      if (!restart) this.stats.expectWait();
      this.destroyStream();
      (this.mode === 'local' ? this.startLocal(t) : this.startHls(t, this.subMode)).then(() => { if (!paused) this.video.play().catch(() => {}); }).catch(e => this.fail(e));
    }

    togglePlay() {
      if (this.video.paused) this.video.play().catch(() => {}); else this.video.pause();
    }

    // ---------- watch tracking ----------
    // Plex ends a converted (HLS) session after a few idle minutes; the next segment then gives 404.
    // So the timeline also goes out while paused, and HLS sessions get a ping every 30 s.
    startTimers() {
      clearInterval(this.timer);
      let tick = 0;
      this.timer = setInterval(() => {
        this.report(this.video.paused ? 'paused' : 'playing');
        if (this.mode === 'hls' && this.transcodeSession && ++tick % 3 === 0) {
          this.plex.ping(this.transcodeSession)
            .then(() => this.stats.ping(200), (e) => this.stats.ping(e?.status || 0));
        }
      }, 10000);
    }

    // Resolves with the server's stop when the answer has one (then the stop screen shows), else null.
    report(state, { timeout, from = 'timeline' } = {}) {
      if (!this.meta || !this.plex.server) return;
      if (this.converting && state !== 'stopped') return Promise.resolve(null);
      const t = this.time();
      const id = this.playbackId;
      const req = this.plex.timeline({ ratingKey: this.meta.ratingKey, state, time: t * 1000, duration: this.duration * 1000, sessionId: this.playbackId, timeout,
        media: this.media?.id, mode: this.mode, audioId: this.audioId, subId: this.subId, convertSession: this.mode === 'hls' ? this.transcodeSession : null });
      if (!this.scrobbled && this.duration && t / this.duration > 0.9) {
        this.scrobbled = true;
        this.plex.scrobble(this.meta.ratingKey).catch(() => {});
      }
      // The answer to the exit report would show a stop screen on the next screen.
      if (state === 'stopped') return req;
      return Promise.resolve(req).then((r) => {
        const stop = this.plex.termination(r?.body?.MediaContainer);
        if (!stop || !this.meta || id !== this.playbackId) return null;
        this.serverStopped(stop, from);
        return stop;
      }, () => null);
    }

    // ---------- markers, skip, next ----------
    drawMarkers() {
      this.markersEl.replaceChildren(...this.markers.map(m => h('div.mk', {
        title: m.type,
        style: { left: `${(m.start / this.duration) * 100}%`, width: `${((m.end - m.start) / this.duration) * 100}%` }
      })), ...this.chapters.slice(1).map(c => h('div.ch', { style: { left: `${(c.start / this.duration) * 100}%` } })));
    }

    // ---------- preview pictures and chapters ----------
    // A box with a preview picture, the time and the chapter name; it follows a time on its parent's width.
    previewBox() {
      const img = h('img', { alt: '', decoding: 'async' });
      const box = h('div.seek-hover', img, h('div.pv-sheet'), h('span.pv-text'));
      // Only preview thumbnails count here; a chapter picture says nothing about them.
      const isIndex = () => /\/indexes\/sd\//.test(img.getAttribute('src') || '');
      img.addEventListener('load', () => { if (isIndex()) this.previewState = 'ok'; });
      // The server made no thumbnails for this file after all: stop asking (unless some loaded already).
      img.addEventListener('error', () => {
        if (!img.getAttribute('src')) return;
        if (isIndex() && this.previewState !== 'ok') this.previewState = 'none';
        box.classList.remove('pic');
      });
      return box;
    }

    // Plex's preview pictures ("video preview thumbnails"), one every few seconds of the file; null when there are none.
    previewUrl(t) {
      if (this.previewState === 'none' || this.plex.kind !== 'plex' || !this.part?.id || !this.plex.server) return null;
      const ms = Math.max(0, Math.floor(t / 10) * 10) * 1000;
      return this.plex.url(`/library/parts/${this.part.id}/indexes/sd/${ms}`, { 'X-Plex-Token': this.plex.server.token });
    }

    // Jellyfin's previews are sheets with many small pictures; this shows one of them in `el`.
    previewSheet(t) { return this.plex.preview ? this.plex.preview(this.meta, this.media, t) : null; }
    drawSheet(el, s, width) {
      const w = width, ht = Math.round(width * s.ratio);
      const bg = `url("${s.url}")`;
      if (el.dataset.url !== s.url) { el.dataset.url = s.url; el.style.backgroundImage = bg; }
      Object.assign(el.style, { width: w + 'px', height: ht + 'px', backgroundSize: `${w * s.cols}px ${ht * s.rows}px`, backgroundPosition: `${-s.x * w}px ${-s.y * ht}px` });
      return el;
    }

    showPreview(box, t) {
      if (!this.meta) return;
      const d = this.duration || 1;
      const ch = this.chapterAt(t);
      // Without preview thumbnails on the server, the picture of the chapter (when it has one) stands in.
      const sheet = this.previewSheet(t);
      const url = sheet ? null : this.previewUrl(t) || (ch?.thumb ? this.plex.image(ch.thumb, 320, 180) : null);
      const img = box.firstChild;
      if (url && img.getAttribute('src') !== url) img.src = url;
      if (sheet) this.drawSheet(img.nextSibling, sheet, 240);
      box.classList.toggle('sheet', !!sheet);
      box.classList.toggle('pic', !!url || !!sheet);
      box.lastChild.replaceChildren(h('b', fmtTime(t)), ch ? h('small', ch.title) : '');
      // Keep the box inside its bar at both ends.
      const w = box.parentElement.clientWidth, half = box.offsetWidth / 2;
      box.style.left = `${Math.max(half, Math.min(w - half, (t / d) * w))}px`;
    }

    chapterAt(t) {
      let cur = null;
      for (const c of this.chapters || []) if (c.start <= t + 0.5) cur = c;
      return cur;
    }

    // Next (dir 1) or previous (dir -1) chapter. Back goes to the start of the current chapter first,
    // unless it began less than 3 s ago.
    jumpChapter(dir) {
      if (!this.chapters?.length) return;
      const t = this.holdTarget ?? this.time();
      this.holdTarget = null;
      const c = dir > 0 ? this.chapters.find(x => x.start > t + 1) : this.chapters.filter(x => x.start < t - 3).pop() || this.chapters[0];
      if (!c) return toast('This is the last chapter.');
      this.seekTo(c.start);
      this.flashHoldBar(c.start);
      if (!sofa.tv || this.root.classList.contains('show-ui')) toast(c.title);
    }

    // The slim time bar with the preview, for 2 s, while the controls are hidden (TV).
    flashHoldBar(t) {
      if (!sofa.tv || this.root.classList.contains('show-ui')) return;
      this.holdBar.classList.add('on');
      clearTimeout(this.holdBarTimer);
      this.holdBarTimer = setTimeout(() => this.holdBar.classList.remove('on'), 2000);
      this.updateUi();
      this.showPreview(this.holdPreview, t ?? this.time());
    }

    async findNext() {
      const key = this.meta.ratingKey;
      try {
        const leaves = await this.plex.allLeaves(this.meta.grandparentRatingKey);
        if (!this.meta || this.meta.ratingKey !== key) return;
        const i = leaves.findIndex(l => l.ratingKey === key);
        this.nextEp = i >= 0 ? leaves[i + 1] || null : null;
        this.leaves = leaves;
      } catch { this.nextEp = null; }
      this.nextBtn.disabled = !this.nextEp;
    }

    activeMarker(t) {
      return this.markers.find(m => t >= m.start && t < m.end - 0.5);
    }

    onTick() {
      if (!this.meta) return;
      const t = this.time();
      this.updateUi();
      if (this.tile) return;

      const m = this.activeMarker(t);
      const s = this.settings;
      if (m && m.type === 'intro') {
        if (s.autoSkipIntro && !this.skipped.has(m)) { this.skipped.add(m); this.seekTo(m.end); toast('Intro skipped'); return; }
        this.showSkip('Skip Intro', m);
      } else if (m && m.type === 'credits') {
        const hasNext = this.isEpisode && this.nextEp;
        if (s.autoSkipCredits && !this.skipped.has(m) && (!m.final || hasNext)) {
          this.skipped.add(m);
          if (m.final) this.playNext(); else this.seekTo(m.end);
          return;
        }
        if (m.final && hasNext && s.autoPlayNext && !this.nextCancelled) this.skipBtn.classList.remove('on');
        else this.showSkip(m.final && hasNext ? 'Next Episode' : 'Skip Credits', m);
      } else {
        this.skipBtn.classList.remove('on');
        this.skipTarget = null;
      }

      // Next-episode countdown: at the final credits marker, or 30 s before the end.
      if (this.isEpisode && this.nextEp && s.autoPlayNext && !this.nextCancelled) {
        const credits = this.markers.find(x => x.type === 'credits' && x.final) ||
          this.markers.filter(x => x.type === 'credits').sort((a, b) => b.start - a.start)[0];
        const at = credits ? credits.start : this.duration - 30;
        if (t >= at && t < this.duration - 0.5) this.showNextCard(); else this.hideNextCard();
      } else {
        this.hideNextCard();
      }
    }

    showSkip(label, marker) {
      this.skipTarget = marker;
      this.skipBtn.textContent = label;
      this.skipBtn.classList.add('on');
    }

    doSkip() {
      const m = this.skipTarget;
      if (!m) return;
      this.skipped.add(m);
      if (m.type === 'credits' && m.final) {
        if (this.isEpisode && this.nextEp) this.playNext(); else this.onEnded();
        return;
      }
      this.seekTo(m.end);
    }

    showNextCard() {
      if (this.nextCard.classList.contains('on')) return;
      const ep = this.nextEp;
      let left = this.settings.nextCountdown;
      const count = h('span.count', String(left));
      this.nextCard.replaceChildren(
        h('img', { src: ep.thumb ? this.plex.image(ep.thumb, 320, 180) : '' }),
        h('div.nc-body',
          h('div.nc-label', 'Next episode in ', count, ' s'),
          h('div.nc-title', `${epCode(ep)} · ${ep.title}`),
          h('div.nc-actions',
            h('button.btn.primary', { onclick: () => this.playNext() }, 'Play now'),
            h('button.btn', { onclick: () => { this.nextCancelled = true; this.hideNextCard(); } }, 'Cancel')
          )
        )
      );
      this.nextCard.classList.add('on');
      clearInterval(this.countTimer);
      this.countTimer = setInterval(() => {
        if (this.video.paused) return;
        left -= 1;
        count.textContent = String(Math.max(0, left));
        if (left <= 0) this.playNext();
      }, 1000);
    }

    hideNextCard() {
      if (!this.nextCard.classList.contains('on')) return;
      clearInterval(this.countTimer);
      this.nextCard.classList.remove('on');
    }

    playNext() {
      const ep = this.nextEp;
      clearInterval(this.countTimer);
      this.nextCard.classList.remove('on');
      if (!ep) return;
      if (!this.scrobbled) { this.scrobbled = true; this.plex.scrobble(this.meta.ratingKey).catch(() => {}); }
      const resume = ep.viewOffset && !ep.viewCount ? ep.viewOffset / 1000 : 0;
      this.play(ep, { startAt: resume });
    }

    onEnded() {
      if (!this.scrobbled && this.meta) { this.scrobbled = true; this.plex.scrobble(this.meta.ratingKey).catch(() => {}); }
      if (this.tile) return;
      if (this.isEpisode && this.nextEp && this.settings.autoPlayNext && !this.nextCancelled) this.playNext();
      else this.exit();
    }

    // ---------- popovers: tracks, quality, episodes ----------
    togglePop(kind, e) {
      e.stopPropagation();
      if (this.pop.dataset.kind === kind && this.pop.classList.contains('on')) return this.closePop();
      const item = (cls, active, label, detail, fn) => h(`button.${cls}` + (active ? '.active' : ''), { onclick: () => { this.closePop(); fn(); } },
        h('span.t-check', active ? icon('check', { size: 14, stroke: 2.5 }) : null),
        h('span', h('b', label), detail ? h('small', detail) : null));
      let body;
      if (kind === 'tracks') {
        const audio = this.audioStreams.map(a => item('t-item', a.id === this.audioId, a.language || a.displayTitle || `Track ${a.index}`,
          [a.audioChannelLayout || (a.channels ? `${a.channels} ch` : ''), String(a.codec || '').toUpperCase(), a.title, a.default ? 'default' : ''].filter(Boolean).join(' · '),
          () => this.changeAudio(a)));
        const subs = [item('t-item', this.subId == null, 'Off', null, () => this.changeSub(null))].concat(this.subStreams.map(x => item('t-item', x.id === this.subId,
          x.language || x.displayTitle || `Track ${x.index}`,
          [x.forced ? 'forced' : '', x.title, String(x.codec || '').toUpperCase(), Subtitles.isTextSub(x) ? '' : 'converted'].filter(Boolean).join(' · '),
          () => this.changeSub(x))));
        const boost = this.settings.audioBoost || 100;
        const boostRow = sofa.tv && !this.plex.canBoost ? null : h('div.boost-row', h('div.eyebrow', 'Volume boost'),
          h('div.tabs.sm', [100, 150, 200, 300].map(v => h('button.tab' + (v === boost ? '.active' : ''), {
            onclick: (ev) => { ev.stopPropagation(); this.setBoost(v); this.pop.dataset.kind = ''; this.togglePop('tracks', ev); }
          }, `${v}%`))));
        body = h('div.tracks',
          h('div.tracks-cols',
            h('div.tracks-col', h('div.eyebrow', 'Audio'), audio, boostRow),
            h('div.tracks-col', h('div.eyebrow', 'Subtitles'), subs)),
          h('div.tracks-foot',
            h('span', this.isEpisode ? `Remembered for ${this.meta.grandparentTitle}` : 'Applies to this movie'),
            h('button', { onclick: () => this.openSubtitleStyle() }, 'Subtitle style')));
        this.root.classList.add('tracks-open');
      } else if (kind === 'quality') {
        body = h('div.qmenu', h('div.eyebrow', 'Quality'),
          QUALITY.map(q => item('t-item', q.id === this.quality, q.label, null, () => this.changeQuality(q.id))),
          item('t-item', this.stats.isOn, 'Playback stats', 'Buffer, segments, errors (D)', () => this.toggleStats()));
      } else if (kind === 'chapters') {
        const cur = this.chapterAt(this.time());
        body = h('div.eps-panel', h('div.eyebrow', 'Chapters'),
          this.chapters.map(c => {
            const sheet = c.thumb ? null : this.previewSheet(c.start);
            const pic = c.thumb ? this.plex.image(c.thumb, 192, 108) : sheet ? null : this.previewUrl(c.start);
            return h('button.e-item' + (c === cur ? '.active' : ''), { onclick: () => { this.closePop(); this.seekTo(c.start); } },
              h('div.art', sheet ? this.drawSheet(h('div.pv-sheet'), sheet, 96) : pic ? h('img', { src: pic, loading: 'lazy', alt: '' }) : null),
              h('span', h('b', c.title), h('small', fmtTime(c.start))));
          }));
      } else {
        const season = (this.leaves || []).filter(l => l.parentRatingKey === this.meta.parentRatingKey);
        body = h('div.eps-panel', h('div.eyebrow', this.meta.parentTitle || 'Episodes'),
          season.map(ep => h('button.e-item' + (ep.ratingKey === this.meta.ratingKey ? '.active' : ''), {
            onclick: () => { this.closePop(); if (ep.ratingKey !== this.meta.ratingKey) this.play(ep, { startAt: ep.viewOffset && !ep.viewCount ? ep.viewOffset / 1000 : 0 }); }
          },
          h('div.art', ep.thumb ? h('img', { src: this.plex.image(ep.thumb, 192, 108), loading: 'lazy' }) : null),
          h('span', h('b', `${epCode(ep)} · ${ep.title}`), h('small', ep.duration ? fmtDuration(ep.duration) : '')))));
        if (!season.length) body.append(h('div.muted.small', { style: { padding: '8px 10px' } }, 'Loading…'));
      }
      this.pop.replaceChildren(body);
      this.pop.dataset.kind = kind;
      this.pop.classList.add('on');
      body.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    }
    closePop() {
      this.pop.classList.remove('on');
      this.root.classList.remove('tracks-open');
    }

    // Volume boost (settings.audioBoost, 100–300 %): video -> gain -> limiter -> speakers.
    // The Web Audio graph is built on first use; a media element cannot leave it again, so 100 % sets gain 1 and turns the limiter off.
    applyBoost() {
      if (this.tile || sofa.tv) return;
      const boost = (this.settings.audioBoost || 100) / 100;
      if (boost <= 1 && !this.gain) return;
      if (!this.gain) {
        const ctx = this.audioCtx = new AudioContext();
        this.gain = ctx.createGain();
        this.limiter = ctx.createDynamicsCompressor();
        ctx.createMediaElementSource(this.video).connect(this.gain).connect(this.limiter).connect(ctx.destination);
      }
      const l = this.limiter;
      l.threshold.value = boost > 1 ? -3 : 0;
      l.ratio.value = boost > 1 ? 20 : 1;
      l.knee.value = 0;
      l.attack.value = 0.003;
      l.release.value = 0.25;
      this.gain.gain.value = boost;
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
      this.uiState = null;
    }

    setBoost(pct) {
      this.app.saveSettings({ audioBoost: pct });
      if (sofa.tv) return this.load(this.time());
      this.applyBoost();
      this.updateUi();
    }

    // Playback stats box (settings.debugOverlay): key D or Quality → Playback stats. The choice stays after a restart.
    toggleStats() {
      const on = !this.stats.isOn;
      this.app.saveSettings({ debugOverlay: on });
      if (on) this.stats.on(); else this.stats.off();
    }

    togglePip() {
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
      else this.video.requestPictureInPicture().catch(() => toast('Picture in picture is not available.'));
    }

    saveSeriesPref(patch) {
      if (!this.isEpisode) return;
      const key = this.meta.grandparentRatingKey;
      const all = { ...this.settings.seriesPrefs };
      all[key] = { ...(all[key] || {}), ...patch };
      this.app.saveSettings({ seriesPrefs: all });
    }

    changeAudio(a) {
      if (a.id === this.audioId) return;
      this.audioId = a.id;
      if (langOf(a)) this.saveSeriesPref({ audioLang: langOf(a) });
      // A file that plays directly on a TV switches its sound track without reloading, when the TV plays that sound.
      if (this.mode === 'direct' && this.canNativeAudio() && DIRECT_AUDIO.includes(String(a.codec).toLowerCase())) {
        this.setNativeAudio(a);
        this.plex.selectStreams(this.part.id, { audioStreamID: a.id }).catch(() => {});
        return;
      }
      this.forceHls = false;
      this.load(this.time());
    }

    changeSub(x) {
      if ((x?.id ?? null) === this.subId) return;
      const prev = this.sub;
      this.subId = x?.id ?? null;
      this.saveSeriesPref({ subtitleLang: x ? langOf(x) || 'off' : 'off' });
      this.burnSubs = false;
      // Subtitles LG's player draws switch (or turn off) without reloading too.
      if (this.mode === 'direct' && (prev ? this.canNativeSub(prev) : this.canNativeSub(x)) && (!x || this.canNativeSub(x))) {
        this.setNativeSub(x || null);
        this.plex.selectStreams(this.part.id, { subtitleStreamID: this.subId ?? 0 }).catch(() => {});
        return;
      }
      // External text subtitles switch without reloading the video.
      const simple = (s) => !s || (textFile(s) && !(this.mode === 'direct' && this.canNativeSub(s)));
      if (simple(prev) && simple(x) && (this.mode === 'direct' || this.subMode === 'none')) {
        this.overlay.clear();
        if (x) this.loadExternalSub(x);
        this.plex.selectStreams(this.part.id, { subtitleStreamID: this.subId ?? 0 }).catch(() => {});
        return;
      }
      this.forceHls = false;
      this.load(this.time());
    }

    changeQuality(id) {
      this.qualityOverride = null;
      this.app.saveSettings({ quality: id });
      this.forceHls = false;
      this.load(this.time());
    }

    // ---------- UI ----------
    updateUi() {
      // During a hold on a converted stream, show the target, not the old position.
      const t = this.holdTarget ?? this.time();
      const d = this.duration || 1;
      // Icons are rebuilt only when their state changes.
      const state = `${this.video.paused}|${this.video.muted || this.video.volume === 0}|${this.mode}|${this.quality}|${this.settings.audioBoost}`;
      if (state !== this.uiState) {
        this.uiState = state;
        const boost = sofa.tv ? this.tvBoost : this.settings.audioBoost || 100;
        this.boostEl.textContent = boost > 100 ? `${boost}%` : '';
        this.boostEl.style.display = boost > 100 ? '' : 'none';
        this.playBtn.replaceChildren(icon(this.video.paused ? 'play' : 'pause', { size: 20 }));
        this.muteBtn.replaceChildren(icon(this.video.muted || this.video.volume === 0 ? 'volume-x' : 'volume-2', { size: 20 }));
        // A Direct Play preference that fell back to a converted stream plays at original quality.
        const label = this.mode === 'direct' || this.mode === 'local' ? 'Direct Play' : this.quality === 'direct' ? 'Original' : QUALITY.find(q => q.id === this.quality)?.short;
        this.qualBtn.replaceChildren(icon('gauge', { size: 16 }), label || 'Quality');
      }
      this.timeEl.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
      this.seekFill.style.width = `${(t / d) * 100}%`;
      this.seekThumb.style.left = `${(t / d) * 100}%`;
      if (document.activeElement === this.seek) this.showPreview(this.seekHover, t);
      this.holdTime.textContent = this.timeEl.textContent;
      this.holdFill.style.width = this.seekFill.style.width;
      if (this.holdBar.classList.contains('on')) this.showPreview(this.holdPreview, t);
      const b = this.video.buffered;
      this.seekBuf.style.width = b.length ? `${(b.end(b.length - 1) / d) * 100}%` : '0';
      this.ccBtn.classList.toggle('on', this.subId != null);
      if (this.tile) return;
      if (Math.abs((this.settings.volume ?? 1) - this.video.volume) > 0.01) this.app.saveSettings({ volume: this.video.volume });
    }

    poke() {
      this.root.classList.add('show-ui');
      clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => {
        if (!this.video.paused && !this.pop.classList.contains('on')) this.root.classList.remove('show-ui');
      }, 3000);
    }

    onKey(e) {
      if (this.tile || !this.root.classList.contains('on')) return;
      if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
      // Page Up / Page Down: previous / next chapter. LG remotes send CH + / CH - as the same key codes
      // (sometimes without a key name), and there CH + (up) means the next chapter.
      const k = e.keyCode === 33 ? (sofa.tv ? 'pagedown' : 'pageup') : e.keyCode === 34 ? (sofa.tv ? 'pageup' : 'pagedown') : e.key.toLowerCase();
      // TV remote: with the controls visible the arrows move the focus (tvnav.js). With them hidden,
      // OK plays/pauses (or skips), left/right seek and up/down show the controls.
      // On the seek bar left/right scrub (held: faster) and OK plays at the chosen spot or plays/pauses.
      if (sofa.tv) {
        const popOn = this.pop.classList.contains('on');
        const shown = this.root.classList.contains('show-ui') || popOn;
        if (shown && e.target === this.seek && ['arrowleft', 'arrowright', 'enter'].includes(k)) {
          e.preventDefault();
          this.poke();
          if (k === 'enter') { if (!this.endHold({ play: true })) this.togglePlay(); }
          else this.holdSkip(e, k === 'arrowleft' ? -1 : 1);
          return;
        }
        // OK with nothing focused in the controls (e.g. right after pausing) plays/pauses and lands on Play.
        if (shown && k === 'enter' && !popOn && !this.controls.contains(document.activeElement)) {
          e.preventDefault(); this.togglePlay(); this.poke(); this.playBtn.focus(); return;
        }
        if (shown && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'enter'].includes(k)) { this.poke(); return; }
        // Pausing with OK puts the focus on Play, so the next OK resumes.
        if (!shown && k === 'enter') { e.preventDefault(); if (this.skipTarget) this.doSkip(); else { this.togglePlay(); this.poke(); this.playBtn.focus(); } return; }
        if (!shown && (k === 'arrowup' || k === 'arrowdown')) { e.preventDefault(); this.poke(); this.playBtn.focus(); return; }
      }
      const map = {
        ' ': () => this.togglePlay(), k: () => this.togglePlay(),
        arrowleft: () => this.holdSkip(e, -1), arrowright: () => this.holdSkip(e, 1),
        arrowup: () => { this.video.volume = Math.min(1, this.video.volume + 0.05); },
        arrowdown: () => { this.video.volume = Math.max(0, this.video.volume - 0.05); },
        f: () => sofa.fullscreen(), m: () => { this.video.muted = !this.video.muted; },
        n: () => this.playNext(), s: () => this.doSkip(), d: () => this.toggleStats(),
        pageup: () => this.jumpChapter(-1), pagedown: () => this.jumpChapter(1),
        escape: () => {
          if (this.pop.classList.contains('on')) return this.closePop();
          if (!sofa.tv && window.innerHeight === screen.height && window.innerWidth === screen.width) sofa.fullscreen(false);
          else this.exit();
        },
        backspace: () => this.exit()
      };
      if (map[k]) {
        e.preventDefault();
        map[k]();
        // On a TV, seeking with the arrows or by chapter keeps the controls hidden.
        if (!(sofa.tv && ['arrowleft', 'arrowright', 'pageup', 'pagedown'].includes(k))) this.poke();
      }
    }
  }

  window.Sofa.Player = Player;
  Object.assign(window.Sofa, { QUALITY, DIRECT_AUDIO, canDecodeVideo });
})();
