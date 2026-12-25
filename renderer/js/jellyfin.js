// Jellyfin API client. It has the same methods as Plex (plex.js) and gives titles in the same shape
// (ratingKey, viewOffset, Media[].Part[].Stream[] …), so the views and the player work with both servers.
// Written against Jellyfin 12; needs 10.10 or newer (media segments).
(function () {
  const { qs } = window.Sofa;
  const PRODUCT = 'Buffer Zone';
  const TICKS = 10000;           // Jellyfin ticks per millisecond
  const LIST_FIELDS = 'ChildCount,RecursiveItemCount,DateCreated,Genres,Overview,OriginalTitle';

  const SORTS = {
    addedAt: 'DateCreated', titleSort: 'SortName', year: 'ProductionYear', audienceRating: 'CommunityRating',
    rating: 'CriticRating', lastViewedAt: 'DatePlayed', originallyAvailableAt: 'PremiereDate'
  };
  const TYPES = { Movie: 'movie', Series: 'show', Season: 'season', Episode: 'episode', BoxSet: 'collection' };
  const STREAM_TYPES = { Video: 1, Audio: 2, Subtitle: 3 };
  // Files use either ISO 639-2 form; the app's settings use these ones.
  const LANG = {
    deu: 'ger', fra: 'fre', nld: 'dut', ces: 'cze', slk: 'slo', ell: 'gre', zho: 'chi',
    en: 'eng', sl: 'slv', hr: 'hrv', sr: 'srp', bs: 'bos', de: 'ger', fr: 'fre', es: 'spa', it: 'ita', pt: 'por', nl: 'dut', pl: 'pol',
    cs: 'cze', sk: 'slo', hu: 'hun', ru: 'rus', uk: 'ukr', sv: 'swe', no: 'nor', da: 'dan', fi: 'fin', el: 'gre', tr: 'tur', ja: 'jpn',
    ko: 'kor', zh: 'chi', ar: 'ara', hi: 'hin'
  };

  const msOf = (ticks) => (ticks ? Math.round(ticks / TICKS) : undefined);
  const secOf = (date) => { const t = date ? Date.parse(date) : NaN; return isNaN(t) ? undefined : Math.round(t / 1000); };

  class JellyfinError extends Error {
    constructor(msg, status) { super(msg); this.status = status; }
  }

  class Jellyfin {
    // saved: { url, serverId, serverName, userId, userName } from the settings, or null before the first sign-in.
    constructor(clientId, saved, token) {
      this.kind = 'jellyfin';
      this.clientId = clientId;
      this.saved = saved || null;
      this.token = token || null;
      this.server = null;          // same shape as Plex: { name, id, base, token, local, relay }
      this.library = new Map();    // item id -> library id, filled by the lists
      this.sessions = new Map();   // player playback id -> what the server knows about it
    }

    // What this server can do; the views and the player ask before they show an option.
    get canBoost() { return false; }          // no volume boost in converted streams
    get absoluteHls() { return true; }        // a converted stream lists the whole file, so a seek needs no new session

    authHeader(token = this.token) {
      const v = (s) => encodeURIComponent(String(s || ''));
      return `MediaBrowser Client="${v(PRODUCT)}", Device="${v(sofa.device || 'Windows')}", DeviceId="${v(this.clientId)}", Version="${v(sofa.version || '0')}"`
        + (token ? `, Token="${v(token)}"` : '');
    }

    async request(base, path, { method = 'GET', params, body, timeout, accept = 'application/json' } = {}) {
      const q = params ? qs(params) : '';
      const headers = { Accept: accept, Authorization: this.authHeader() };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await sofa.http({
        url: base + path + (q ? (path.includes('?') ? '&' : '?') + q : ''), method, headers, timeout,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      if (!res.ok) throw new JellyfinError(res.status ? `Server request failed: ${path} (${res.status})` : 'The server does not answer.', res.status);
      return res.body;
    }
    api(path, opts) { return this.request(this.server.base, path, opts); }
    list(params, path = '/Items') {
      return this.api(path, { params: { userId: this.saved.userId, enableImageTypes: 'Primary,Backdrop,Thumb', imageTypeLimit: 1, ...params } });
    }

    // ---------- server address and sign-in ----------
    // Turns what the user typed into addresses to try, most likely first.
    static addresses(text) {
      let t = String(text || '').trim().replace(/\/+$/, '').replace(/\/web(\/.*)?$/i, '');
      if (!t) return [];
      const hasScheme = /^https?:\/\//i.test(t);
      const host = t.replace(/^https?:\/\//i, '');
      const hasPort = /^[^/]+:\d+/.test(host);
      if (hasScheme) return hasPort || host.includes('/') ? [t] : [t, `${t}:8096`];
      if (hasPort) return [`http://${host}`, `https://${host}`];
      return [`http://${host.replace(/^([^/]+)/, '$1:8096')}`, `https://${host}`, `http://${host}`];
    }
    // Finds the server at a typed address; returns { url, serverId, serverName, version }.
    async find(text) {
      for (const url of Jellyfin.addresses(text)) {
        const r = await sofa.http({ url: `${url}/System/Info/Public`, headers: { Accept: 'application/json' }, timeout: 6000 });
        if (r.ok && r.body && r.body.Id && r.body.Version) return { url, serverId: r.body.Id, serverName: r.body.ServerName || 'Jellyfin', version: r.body.Version };
      }
      throw new JellyfinError('No Jellyfin server found at this address.');
    }
    async quickConnectOn(url) { return (await this.request(url, '/QuickConnect/Enabled').catch(() => false)) === true; }
    quickConnect(url) { return this.request(url, '/QuickConnect/Initiate', { method: 'POST' }); }
    async quickConnectDone(url, secret) { return !!(await this.request(url, '/QuickConnect/Connect', { params: { secret } })).Authenticated; }
    async signInWithSecret(found, secret) {
      return this.signedIn(found, await this.request(found.url, '/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: secret } }));
    }
    async signInWithPassword(found, name, password) {
      return this.signedIn(found, await this.request(found.url, '/Users/AuthenticateByName', { method: 'POST', body: { Username: name, Pw: password } }));
    }
    signedIn(found, r) {
      this.token = r.AccessToken;
      this.saved = { url: found.url, serverId: found.serverId, serverName: found.serverName, userId: r.User.Id, userName: r.User.Name };
      return this.saved;
    }
    signOut() { return this.request(this.saved.url, '/Sessions/Logout', { method: 'POST' }).catch(() => {}); }

    async connect() {
      const s = this.saved;
      const me = await this.request(s.url, '/Users/Me', { timeout: 8000 });
      s.userName = me.Name;
      const host = (s.url.match(/^https?:\/\/(\[[^\]]+\]|[^:/]+)/i) || [])[1] || '';
      const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || !host.includes('.') || /\.(local|lan|home\.arpa)$/i.test(host);
      this.server = { id: s.serverId, name: s.serverName, owned: true, base: s.url, token: this.token, local, relay: false };
      sofa.log('connected', { kind: 'jellyfin', name: s.serverName, local });
      return this.server;
    }
    async user() { return { id: this.saved.userId, username: this.saved.userName }; }
    async homeUsers() { return []; }

    // ---------- addresses for <video>, <img> and hls.js ----------
    url(path, params = {}) {
      const q = qs(params);
      return this.server.base + path + (q ? (path.includes('?') ? '&' : '?') + q : '');
    }
    image(path, w, h) {
      if (!path) return '';
      if (/^https?:/.test(path)) return path;
      return this.url(path, { fillWidth: Math.round(w), fillHeight: Math.round(h), quality: 90 });
    }
    fileUrl(media, part) {
      return this.url(part.key, { static: 'true', mediaSourceId: media.id, deviceId: this.clientId, ApiKey: this.token });
    }
    async getText(path) {
      // The first request for a subtitle inside a video file waits until the server has read the file.
      const body = await this.api(path, { accept: '*/*', timeout: 180000 });
      return typeof body === 'string' ? body : JSON.stringify(body);
    }

    // ---------- titles in the Plex shape ----------
    map(i, libraryId) {
      const type = TYPES[i.Type];
      if (!type) return null;
      const lib = libraryId || this.library.get(i.Id) || this.library.get(i.SeriesId);
      if (lib) { this.library.set(i.Id, lib); if (i.SeriesId) this.library.set(i.SeriesId, lib); }
      const img = (id, kind, tag) => (id && tag ? `/Items/${id}/Images/${kind}?tag=${encodeURIComponent(tag)}` : undefined);
      const u = i.UserData || {};
      const tags = i.ImageTags || {};
      const o = {
        type, ratingKey: i.Id, guid: `jellyfin://${i.Id}`, title: i.Name, year: i.ProductionYear, summary: i.Overview,
        duration: msOf(i.RunTimeTicks), viewOffset: msOf(u.PlaybackPositionTicks), viewCount: u.Played ? Math.max(1, u.PlayCount || 1) : 0,
        lastViewedAt: secOf(u.LastPlayedDate), addedAt: secOf(i.DateCreated), favorite: !!u.IsFavorite,
        contentRating: i.OfficialRating, audienceRating: i.CommunityRating, originallyAvailableAt: i.PremiereDate ? String(i.PremiereDate).slice(0, 10) : undefined,
        thumb: img(i.Id, 'Primary', tags.Primary),
        art: img(i.Id, 'Backdrop/0', (i.BackdropImageTags || [])[0]) || img(i.ParentBackdropItemId, 'Backdrop/0', (i.ParentBackdropImageTags || [])[0]),
        Genre: (i.Genres || []).map(tag => ({ tag })),
        librarySectionID: lib, librarySectionTitle: (this.sectionList || []).find(s => s.key === lib)?.title
      };
      if (type === 'show' || type === 'season') {
        o.childCount = i.ChildCount;
        o.leafCount = type === 'show' ? i.RecursiveItemCount : i.ChildCount || i.RecursiveItemCount;
        if (o.leafCount != null) o.viewedLeafCount = Math.max(0, o.leafCount - (u.UnplayedItemCount ?? (u.Played ? 0 : o.leafCount)));
      }
      if (type === 'collection') o.childCount = i.ChildCount;
      if (type === 'season') {
        Object.assign(o, { index: i.IndexNumber, parentRatingKey: i.SeriesId, parentGuid: `jellyfin://${i.SeriesId}`, parentTitle: i.SeriesName, parentThumb: img(i.SeriesId, 'Primary', i.SeriesPrimaryImageTag) });
      }
      if (type === 'episode') {
        Object.assign(o, {
          index: i.IndexNumber, parentIndex: i.ParentIndexNumber, parentRatingKey: i.SeasonId, parentTitle: i.SeasonName,
          grandparentRatingKey: i.SeriesId, grandparentGuid: `jellyfin://${i.SeriesId}`, grandparentTitle: i.SeriesName,
          grandparentThumb: img(i.SeriesId, 'Primary', i.SeriesPrimaryImageTag),
          grandparentArt: img(i.ParentBackdropItemId, 'Backdrop/0', (i.ParentBackdropImageTags || [])[0])
        });
      }
      return o;
    }
    mapAll(body, libraryId) { return ((body && body.Items) || []).map(i => this.map(i, libraryId)).filter(Boolean); }

    // `before`: how many files next to the video (external subtitles) Jellyfin numbers before this stream.
    // id is Jellyfin's number; index is the place in the video file itself, which FFmpeg and LG's player use.
    stream(s, itemId, sourceId, before = 0) {
      const lang = String(s.Language || '').toLowerCase();
      const code = lang === 'und' ? '' : LANG[lang] || lang;
      const name = ((window.Sofa.LANGUAGES || []).find(l => l[0] === code) || [])[1];
      const o = {
        id: s.Index, index: s.Index - before, streamType: STREAM_TYPES[s.Type], codec: String(s.Codec || '').toLowerCase(), profile: s.Profile,
        languageCode: code, language: name || s.LocalizedLanguage || (code ? code.toUpperCase() : undefined), title: s.Title, displayTitle: s.DisplayTitle,
        default: !!s.IsDefault, forced: !!s.IsForced, channels: s.Channels, audioChannelLayout: s.ChannelLayout
      };
      if (o.streamType === 3 && s.IsTextSubtitleStream) {
        const file = `/Videos/${itemId}/${sourceId}/Subtitles/${s.Index}/0/Stream.${/^(ass|ssa)$/.test(o.codec) ? 'ass' : 'vtt'}`;
        // key: a file next to the video. extractKey: inside the video; the server takes it out on request.
        if (s.IsExternal) o.key = file; else o.extractKey = file;
      }
      return o;
    }
    mediaOf(src, itemId) {
      const all = src.MediaStreams || [];
      const streams = all.filter(s => STREAM_TYPES[s.Type]).map(s => this.stream(s, itemId, src.Id, all.filter(x => x.IsExternal && x.Index < s.Index).length));
      const v = (src.MediaStreams || []).find(s => s.Type === 'Video') || {};
      const names = String(src.Container || '').toLowerCase().split(',');
      const container = names.includes('mp4') ? 'mp4' : names[0];
      const w = v.Width || 0, ht = v.Height || 0;
      const res = w > 1920 || ht > 1088 ? '4k' : w > 1280 || ht > 720 ? '1080' : w > 854 || ht > 480 ? '720' : ht ? String(ht) : undefined;
      return {
        id: src.Id, container, duration: msOf(src.RunTimeTicks), bitrate: src.Bitrate ? src.Bitrate / 1000 : undefined, width: v.Width, height: v.Height,
        videoCodec: v.Codec, videoResolution: res,
        // The path is also how the LG player's own list of streams is searched (lgMediaId in player.js).
        Part: [{ id: src.Id, key: `/Videos/${itemId}/stream${container ? '.' + container : ''}`, Stream: streams }]
      };
    }

    // ---------- libraries ----------
    async sections() {
      const r = await this.api('/UserViews', { params: { userId: this.saved.userId } });
      this.sectionList = (r.Items || []).filter(v => ['movies', 'tvshows'].includes(v.CollectionType))
        .map(v => ({ key: v.Id, title: v.Name, type: v.CollectionType === 'movies' ? 'movie' : 'show' }));
      return this.sectionList;
    }
    section(id) { return (this.sectionList || []).find(s => s.key === id); }
    kindOf(id) { return this.section(id)?.type === 'show' ? 'Series' : 'Movie'; }
    // One request per library, so every title carries its library (the lists do not name it).
    async perLibrary(fn) {
      const all = await Promise.all((this.sectionList || []).map(s => fn(s).then(r => this.mapAll(r, s.key))));
      return [].concat(...all);
    }

    async sectionItems(id, { sort = 'titleSort', genre, unwatched, start = 0, size = 60 } = {}) {
      const [key, dir] = sort.split(':');
      const by = SORTS[key] || 'SortName';
      const r = await this.list({
        parentId: id, recursive: true, includeItemTypes: this.kindOf(id), collapseBoxSetItems: false, fields: LIST_FIELDS,
        sortBy: by === 'SortName' ? by : `${by},SortName`, sortOrder: by === 'SortName' ? (dir === 'desc' ? 'Descending' : 'Ascending') : `${dir === 'desc' ? 'Descending' : 'Ascending'},Ascending`,
        genres: genre, isPlayed: unwatched ? false : undefined, startIndex: start, limit: size
      });
      return { items: this.mapAll(r, id), total: r.TotalRecordCount ?? 0 };
    }
    async genres(id) {
      const r = await this.api('/Genres', { params: { userId: this.saved.userId, parentId: id, includeItemTypes: this.kindOf(id), sortBy: 'SortName', enableImages: false } });
      return (r.Items || []).map(g => ({ key: g.Name, title: g.Name }));
    }
    // Letter counts in title order; Jellyfin has no request for them.
    async firstCharacter(id) {
      const r = await this.api('/Items', { params: { userId: this.saved.userId, parentId: id, recursive: true, includeItemTypes: this.kindOf(id), collapseBoxSetItems: false, fields: 'SortName', sortBy: 'SortName', sortOrder: 'Ascending', enableImages: false, enableUserData: false } });
      const out = [];
      for (const i of r.Items || []) {
        const c = String(i.SortName || i.Name || '').normalize('NFD').charAt(0).toUpperCase();
        const L = /[A-Z]/.test(c) ? c : '#';
        const last = out[out.length - 1];
        if (last && last.title === L) last.size++; else out.push({ title: L, size: 1 });
      }
      return out;
    }
    async collections() {
      return this.mapAll(await this.list({ recursive: true, includeItemTypes: 'BoxSet', fields: 'ChildCount', sortBy: 'SortName' }));
    }
    async collectionItems(id) { return this.mapAll(await this.list({ parentId: id, fields: LIST_FIELDS, sortBy: 'PremiereDate,SortName' })); }

    // ---------- home ----------
    continueWatching() {
      return this.perLibrary(s => this.list({ parentId: s.key, mediaTypes: 'Video', limit: 30, fields: 'DateCreated', enableTotalRecordCount: false }, '/UserItems/Resume'));
    }
    onDeck() {
      return this.perLibrary(s => (s.type === 'show'
        ? this.list({ parentId: s.key, limit: 30, fields: 'DateCreated', enableResumable: false, enableTotalRecordCount: false }, '/Shows/NextUp')
        : Promise.resolve(null)));
    }
    async search(query) {
      const find = (s, type) => this.list({ parentId: s.key, recursive: true, searchTerm: query, includeItemTypes: type, limit: 20, fields: LIST_FIELDS, collapseBoxSetItems: false, enableTotalRecordCount: false });
      const [titles, episode] = await Promise.all([
        this.perLibrary(s => find(s, this.kindOf(s.key))),
        this.perLibrary(s => (s.type === 'show' ? find(s, 'Episode') : Promise.resolve(null)))
      ]);
      return { movie: titles.filter(t => t.type === 'movie'), show: titles.filter(t => t.type === 'show'), episode };
    }

    // ---------- one title ----------
    async libraryOf(id) {
      if (this.library.has(id)) return this.library.get(id);
      const up = await this.api(`/Items/${id}/Ancestors`, { params: { userId: this.saved.userId } }).catch(() => []);
      const hit = (Array.isArray(up) ? up : []).find(a => this.section(a.Id));
      return hit && hit.Id;
    }
    async metadata(id) {
      const [i, segs, lib] = await Promise.all([
        this.api(`/Items/${id}`, { params: { userId: this.saved.userId } }),
        this.api(`/MediaSegments/${id}?includeSegmentTypes=Intro&includeSegmentTypes=Outro`).catch(() => null),
        this.libraryOf(id)
      ]);
      const o = this.map(i, lib);
      if (!o) throw new JellyfinError('This title cannot be shown.');
      const people = (type) => (i.People || []).filter(p => p.Type === type).map(p => ({ tag: p.Name }));
      o.Director = people('Director');
      o.Role = people('Actor');
      if (!o.Director.length) delete o.Director;
      if (!o.Role.length) delete o.Role;
      o.Media = (i.MediaSources || []).map(s => this.mediaOf(s, id));
      o.trickplay = i.Trickplay || null;
      const end = o.duration || 0;
      o.Chapter = (i.Chapters || []).map((c, n, all) => ({
        tag: c.Name, startTimeOffset: msOf(c.StartPositionTicks) || 0, endTimeOffset: n + 1 < all.length ? msOf(all[n + 1].StartPositionTicks) : end,
        thumb: c.ImageTag ? `/Items/${id}/Images/Chapter/${n}?tag=${encodeURIComponent(c.ImageTag)}` : undefined
      }));
      o.Marker = ((segs && segs.Items) || []).filter(s => s.EndTicks > s.StartTicks).map(s => {
        const to = s.EndTicks / TICKS;
        return { type: s.Type === 'Intro' ? 'intro' : 'credits', startTimeOffset: s.StartTicks / TICKS, endTimeOffset: to, final: s.Type === 'Outro' && end > 0 && to > end - 15000 };
      });
      return o;
    }
    async children(id) { return this.mapAll(await this.list({ fields: 'ChildCount,RecursiveItemCount', isMissing: false }, `/Shows/${id}/Seasons`), this.library.get(id)); }
    // Every episode in order; specials (season 0) come last, so "next episode" does not start with them.
    async allLeaves(id) {
      const eps = this.mapAll(await this.list({ fields: 'Overview,DateCreated', isMissing: false }, `/Shows/${id}/Episodes`), this.library.get(id));
      return eps.filter(e => e.parentIndex !== 0).concat(eps.filter(e => e.parentIndex === 0));
    }

    // ---------- watched status and favourites ----------
    scrobble(id) { return this.api(`/UserPlayedItems/${id}`, { method: 'POST', params: { userId: this.saved.userId } }); }
    unscrobble(id) { return this.api(`/UserPlayedItems/${id}`, { method: 'DELETE', params: { userId: this.saved.userId } }); }

    // Jellyfin has no watchlist; its favourites (movies and series of this server) take that place.
    canWatchlist(item) { return item.type === 'movie' || item.type === 'show'; }
    async watchlist() {
      const items = await this.perLibrary(s => this.list({ parentId: s.key, recursive: true, isFavorite: true, includeItemTypes: this.kindOf(s.key), collapseBoxSetItems: false, fields: LIST_FIELDS, sortBy: 'DateCreated', sortOrder: 'Descending' }));
      this.favorites = new Map(items.map(i => [i.guid, i]));
      // Jellyfin does not keep the date of a favourite; the date that the title was added stands in.
      return items.map(i => ({ ...i, thumb: undefined, watchlistedAt: i.addedAt }));
    }
    async watchlistState() { return {}; }
    async findByGuid(guid) {
      const known = this.favorites && this.favorites.get(guid);
      return known ? [known] : [await this.metadata(String(guid).split('/').pop())];
    }
    favorite(guid, on) { return this.api(`/UserFavoriteItems/${String(guid).split('/').pop()}`, { method: on ? 'POST' : 'DELETE', params: { userId: this.saved.userId } }); }
    addToWatchlist(guid) { return this.favorite(guid, true); }
    removeFromWatchlist(guid) { return this.favorite(guid, false); }

    // ---------- converted streams ----------
    // What this device plays inside a converted (HLS) stream. The first codec of a list is the one that the server converts to.
    profile({ bitrate, res }) {
      const can = window.Sofa.DIRECT_AUDIO || [];
      const audio = sofa.tv ? ['ac3', 'eac3'].filter(c => can.includes(c)).concat('aac', 'mp3') : ['aac', 'mp3'].concat(['opus', 'flac'].filter(c => can.includes(c)));
      const video = ['h264'].concat(window.Sofa.canDecodeVideo && window.Sofa.canDecodeVideo({ codec: 'hevc' }) ? 'hevc' : []);
      const [w, ht] = String(res || '').split('x');
      const limit = (Property, Value) => ({ Condition: 'LessThanEqual', Property, Value, IsRequired: false });
      return {
        Name: PRODUCT, MaxStreamingBitrate: bitrate, MaxStaticBitrate: bitrate,
        DirectPlayProfiles: [], ContainerProfiles: [], SubtitleProfiles: [],
        CodecProfiles: res ? [{ Type: 'Video', Conditions: [limit('Width', w), limit('Height', ht)] }] : [],
        TranscodingProfiles: [{
          // LG's player takes HEVC in MPEG-TS; hls.js needs fragmented MP4 for it.
          Type: 'Video', Context: 'Streaming', Protocol: 'hls', Container: sofa.tv ? 'ts' : 'mp4', VideoCodec: video.join(','), AudioCodec: audio.join(','),
          MaxAudioChannels: '6', MinSegments: 1, BreakOnNonKeyFrames: false
        }]
      };
    }
    // Asks for a converted stream. subId is a subtitle to draw into the picture, or null. Returns { url, session, video, audio }.
    async startConvert({ meta, media, audioId, subId, offset, bitrate, res }) {
      const max = bitrate ? bitrate * 1000 : 200000000;
      const r = await this.api(`/Items/${meta.ratingKey}/PlaybackInfo`, {
        method: 'POST', params: { userId: this.saved.userId }, timeout: 30000,
        body: {
          UserId: this.saved.userId, MediaSourceId: media.id, StartTimeTicks: Math.round(offset * 1000) * TICKS, MaxStreamingBitrate: max,
          AudioStreamIndex: audioId ?? undefined, SubtitleStreamIndex: subId ?? -1,
          EnableDirectPlay: false, EnableDirectStream: false, EnableTranscoding: true, AllowVideoStreamCopy: true, AllowAudioStreamCopy: true,
          AlwaysBurnInSubtitleWhenTranscoding: subId != null, DeviceProfile: this.profile({ bitrate: max, res })
        }
      });
      const src = (r.MediaSources || [])[0];
      if (r.ErrorCode || !src || !src.TranscodingUrl) {
        const why = { NotAllowed: 'This Jellyfin user may not convert videos.', NoCompatibleStream: 'The server cannot convert this file for this device.', RateLimitExceeded: 'The server has too many streams for this user.' };
        throw new JellyfinError(why[r.ErrorCode] || 'The server did not start a converted stream.');
      }
      const reasons = (src.TranscodingUrl.match(/[?&]TranscodeReasons=([^&]+)/i) || [])[1];
      sofa.log('jellyfin convert', { container: src.TranscodingContainer, reasons: reasons && decodeURIComponent(reasons) });
      return { url: this.server.base + src.TranscodingUrl, session: r.PlaySessionId };
    }
    stopConvert(session) {
      return this.api('/Videos/ActiveEncodings', { method: 'DELETE', params: { deviceId: this.clientId, playSessionId: session } }).catch(() => {});
    }
    ping(session) { return this.api('/Sessions/Playing/Ping', { method: 'POST', params: { playSessionId: session } }); }
    // The choice of tracks goes to the server with the progress reports.
    async selectStreams() {}

    // ---------- progress reports ----------
    // Reports of one playback go out one after the other: start, progress, stop.
    timeline({ ratingKey, state, time, sessionId, timeout, media, mode, audioId, subId, convertSession }) {
      let s = this.sessions.get(sessionId);
      if (!s) {
        // A stop before the video started must not overwrite the saved position.
        if (state === 'stopped') return Promise.resolve(null);
        s = { started: null, queue: Promise.resolve() };
        this.sessions.set(sessionId, s);
      }
      const play = convertSession || sessionId.replace(/-/g, '');
      const at = (id, ticks) => ({ ItemId: ratingKey, MediaSourceId: media, PlaySessionId: id, PositionTicks: ticks });
      const ticks = Math.max(0, Math.round(time)) * TICKS;
      const send = (path, body) => this.api(path, { method: 'POST', body, timeout });
      const full = { ...at(play, ticks), CanSeek: true, IsPaused: state === 'paused', PlayMethod: mode === 'hls' ? 'Transcode' : 'DirectPlay', AudioStreamIndex: audioId ?? undefined, SubtitleStreamIndex: subId ?? -1 };
      if (state === 'stopped') this.sessions.delete(sessionId);
      s.queue = s.queue.then(async () => {
        if (state === 'stopped') return s.started ? send('/Sessions/Playing/Stopped', at(s.started, ticks)) : null;
        // A new converted stream has a new session id on the server.
        if (s.started !== play) {
          await send('/Sessions/Playing', full);
          s.started = play;
        }
        return send('/Sessions/Playing/Progress', full);
      }).then(() => null, (e) => { sofa.log('progress report failed', state, String(e)); return null; });
      return s.queue;
    }
    // Jellyfin has no "stopped by the owner" answer to a progress report.
    termination() { return null; }

    // ---------- seek bar previews ("trickplay") ----------
    // The server keeps sheets of small pictures. Returns the sheet and the place of the picture in it, or null.
    preview(meta, media, t) {
      const sizes = meta.trickplay && (meta.trickplay[media.id] || Object.values(meta.trickplay)[0]);
      if (!sizes) return null;
      const widths = Object.keys(sizes).map(Number).sort((a, b) => a - b);
      const width = widths.find(w => w >= 240) || widths[widths.length - 1];
      const p = sizes[width];
      if (!p || !p.Interval || !p.ThumbnailCount) return null;
      const n = Math.min(p.ThumbnailCount - 1, Math.max(0, Math.floor(t * 1000 / p.Interval)));
      const per = p.TileWidth * p.TileHeight, k = n % per;
      return {
        url: this.url(`/Videos/${meta.ratingKey}/Trickplay/${width}/${Math.floor(n / per)}.jpg`, { mediaSourceId: media.id, ApiKey: this.token }),
        cols: p.TileWidth, rows: p.TileHeight, x: k % p.TileWidth, y: Math.floor(k / p.TileWidth), ratio: p.Height / p.Width
      };
    }
  }

  Object.assign(window.Sofa, { Jellyfin, JellyfinError });
})();
