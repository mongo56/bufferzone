// App shell: start-up, onboarding, profiles, icon rail, routing and shared helpers.
// Views live in views.js and settings.js; they register on Sofa.views and run with `this` = app.
(function () {
  const S = window.Sofa;
  const { Plex, Jellyfin, Player, h, toast, icon, btn, pill } = S;
  S.views = S.views || {};

  // Content rating -> minimum age. Country prefixes such as "de/12" are removed first.
  const RATING_AGE = {
    'G': 0, 'TV-Y': 0, 'TV-G': 0, 'U': 0, 'APPROVED': 0, 'PASSED': 0,
    'TV-Y7': 7, 'TV-Y7-FV': 7, 'PG': 10, 'TV-PG': 10, '12A': 12, 'PG-13': 13, 'TV-14': 14,
    'R': 17, 'TV-MA': 17, 'NC-17': 18, 'X': 18
  };
  function ageOf(rating) {
    if (!rating) return null;
    const r = String(rating).replace(/^[a-z]{2}\//i, '').toUpperCase();
    if (r in RATING_AGE) return RATING_AGE[r];
    const n = parseInt(r, 10);
    return isNaN(n) ? null : n;
  }
  S.ageOf = ageOf;
  S.DEFAULT_RULES = { restrict: true, maxAge: 12, unrated: 'hide', libraries: null, pinToLeave: true, multiview: false };

  const STEPS = [
    ['Sign in with Plex', 'Use your Plex account'],
    ['Choose a server', 'Pick whose library to watch'],
    ['Pick libraries', 'Hide the ones you do not use'],
    ['Choose profile', 'Plex Home users on that server']
  ];
  const JF_STEPS = [
    ['Find your server', 'The address of your Jellyfin server'],
    ['Sign in', 'With a code or a password'],
    ['Pick libraries', 'Hide the ones you do not use']
  ];

  class App {
    constructor() {
      this.main = document.getElementById('main');
      this.rail = document.getElementById('rail');
      this.history = [];
      this.homeUsers = [];
      this.profile = null;
    }

    async init() {
      this.settings = await sofa.getSettings();
      this.tokens = await this.readTokens();
      this.makeClient();
      this.player = new Player(this);
      this.multiview = new S.MultiView(this);
      this.palette = new S.Palette(this);
      document.addEventListener('keydown', (e) => this.onKey(e));
      setTimeout(() => this.announceUpdate(), 5000);
      await this.start();
    }

    // ---------- the kind of server ----------
    // this.plex is the client of the server in use, Plex or Jellyfin (settings.backend). Both have the same methods.
    get isJellyfin() { return this.settings.backend === 'jellyfin'; }
    makeClient() {
      if (this.isJellyfin) {
        const j = this.settings.jellyfin;
        this.plex = new Jellyfin(this.settings.clientId, j ? { ...j } : null, this.tokens.jellyfin);
      } else {
        this.plex = new Plex(this.settings.clientId);
      }
    }
    // The stored token is the Plex token, or JSON with one token per kind of server once Jellyfin is in use.
    async readTokens() {
      const raw = await sofa.getToken();
      if (raw && raw[0] === '{') { try { return JSON.parse(raw); } catch (e) { return {}; } }
      return raw ? { plex: raw } : {};
    }
    async saveToken(kind, token) {
      if (token) this.tokens[kind] = token; else delete this.tokens[kind];
      await sofa.setToken(this.tokens.jellyfin ? JSON.stringify(this.tokens) : this.tokens.plex || null);
    }
    // Switch between Plex and Jellyfin. The sign-in to the other one stays.
    async useBackend(kind) {
      this.linkToken = null;
      this.saveSettings({ backend: kind });
      this.sections = [];
      this.homeUsers = [];
      this.user = this.profile = this.current = this.onb = null;
      this.history = [];
      this.watchlist = this.watchGuids = this.wlMatch = this.wlAdded = this.wlLoading = null;
      this.makeClient();
      await this.start();
    }

    async start() {
      if (this.isJellyfin) return this.startJellyfin();
      const token = this.tokens.plex;
      if (!token) return this.settings.backend ? this.onboarding(1) : this.chooseBackend();
      this.plex.token = this.plex.accountToken = token;
      try {
        this.user = await this.plex.user();
      } catch (e) {
        if (e.status === 401) { await this.saveToken('plex', null); return this.onboarding(1); }
        return this.showMessage('Cannot reach plex.tv', 'Check your internet connection.', () => this.start(), this.tokens.jellyfin ? 'jellyfin' : null);
      }
      if (!this.settings.serverId) return this.onboarding(2);
      await this.reconnect();
    }

    // ---------- updates ----------
    // The newest release on GitHub. Sets this.updateVersion when it is newer than this app; throws when the check fails.
    async checkUpdate() {
      const res = await sofa.http({ url: 'https://api.github.com/repos/dkrb56/bufferzone/releases/latest', timeout: 10000 });
      const tag = res.ok && res.body && res.body.tag_name;
      if (!tag) throw new Error(`update check failed (${res.status})`);
      const latest = String(tag).replace(/^v/, '');
      const parts = (v) => String(v).split('.').map(n => parseInt(n, 10) || 0);
      const [a, b] = [parts(latest), parts(sofa.version)];
      const diff = [0, 1, 2].map(i => (a[i] || 0) - (b[i] || 0)).find(d => d !== 0) || 0;
      this.updateVersion = diff > 0 ? latest : null;
      return this.updateVersion;
    }
    // At start-up: a short note, and silence when the check fails.
    async announceUpdate() {
      const v = await this.checkUpdate().catch(() => null);
      if (v) S.toast(`Buffer Zone ${v} is available. See Settings → Account.`, 8000);
    }

    saveSettings(patch) {
      Object.assign(this.settings, patch);
      sofa.setSettings(patch);
    }

    onKey(e) {
      if (document.body.classList.contains('playing') || document.body.classList.contains('bare')) return;
      if (this.palette.isOpen || this.multiview.isOpen || document.querySelector('.modal-bg')) return;
      const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
      if ((e.ctrlKey && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing)) {
        e.preventDefault();
        this.palette.open();
      } else if (e.key === 'Backspace' && !typing) {
        this.back();
      } else if (!sofa.tv && this.current?.name === 'home' && !typing && this.homeKeys) {
        this.homeKeys(e);
      }
    }

    // ---------- bare screens ----------
    bare(...children) {
      document.body.classList.add('bare');
      this.rail.replaceChildren();
      this.main.replaceChildren(...children);
    }

    // `other`: also offer the other kind of server ('plex' or 'jellyfin').
    showMessage(title, msg, retry, other) {
      this.bare(h('div.center', h('div.panel', h('h2', title), h('p.muted', msg), retry ? btn('Try again', { kind: 'primary', onclick: retry }) : null,
        other ? h('div', { style: { marginTop: '12px' } }, btn(other === 'plex' ? 'Use Plex' : 'Use Jellyfin', { onclick: () => this.useBackend(other) })) : null)));
    }

    lockup(size) {
      return h('div.lockup', { style: { fontSize: size + 'px', gap: Math.round(size * 0.43) + 'px' } },
        h('img', { src: 'assets/logo-mark.svg', alt: '', style: { width: Math.round(size * 1.6) + 'px', height: Math.round(size * 1.6) + 'px' } }),
        'Buffer Zone');
    }

    // ---------- first screen: Plex or Jellyfin ----------
    chooseBackend() {
      const card = (kind, name, text) => h('button.srv', { style: { width: '100%', textAlign: 'left', color: 'inherit', font: 'inherit' }, onclick: () => this.useBackend(kind) },
        h('div.srv-icon', icon('server', { size: 20 })), h('div', { style: { flex: 1, minWidth: 0 } }, h('div.srv-name', name), h('div.srv-detail', text)), icon('arrow-right', { size: 18 }));
      const right = h('div.onb-right',
        h('h1', 'Which server do you use?'), h('p.onb-help', 'You can use both, and change between them later in Settings.'),
        card('jellyfin', 'Jellyfin', 'A server at home, or one that you know the address of'),
        card('plex', 'Plex', 'Your own server, or one that a friend shares with you'));
      this.bare(h('div.onb', h('div.onb-left', this.lockup(28), h('div.onb-tag', 'A clean player for your movies and series.'),
        h('div.onb-note', 'Buffer Zone is not affiliated with Plex Inc. or the Jellyfin project.')), right));
      right.querySelector('.srv').focus();
    }

    // ---------- onboarding ----------
    onboarding(step, state = {}) {
      if (this.isJellyfin) return this.jfOnboarding(step);
      this.onb = { ...(this.onb || {}), ...state, step };
      const left = h('div.onb-left',
        this.lockup(28),
        h('div.onb-tag', 'A clean player for your friend\'s Plex server.'),
        h('div.steps', STEPS.map(([t, d], i) => {
          const n = i + 1;
          const cls = n < step ? '.done' : n === step ? '.cur' : '';
          const detail = n === 1 && this.user ? `Signed in as ${this.user.username || this.user.email}` : d;
          return h('div.step' + cls, h('div.step-dot', n < step ? icon('check', { size: 14, stroke: 3 }) : String(n)), h('div', h('div.step-t', t), h('div.step-d', detail)));
        })),
        h('div.onb-note', 'You sign in on the Plex website. This app never sees your password. Buffer Zone is not affiliated with Plex Inc.'));
      const right = h('div.onb-right');
      this.bare(h('div.onb', left, right));
      right.append(h('div.onb-step', `Step ${step} of 4`));
      ({ 1: () => this.onbSignIn(right), 2: () => this.onbServers(right), 3: () => this.onbLibraries(right), 4: () => this.onbProfiles(right) })[step]();
    }

    onbSignIn(right) {
      if (sofa.tv) return this.onbSignInTV(right);
      const status = h('p.muted');
      const b = btn('Sign in with Plex', { kind: 'primary', size: 'lg', icon: 'arrow-right', onclick: () => this.login(b, status) });
      right.append(h('h1', 'Sign in with Plex'), h('p.onb-help', 'Your browser opens the Plex website. Sign in there, then come back here.'), b, h('div', { style: { marginTop: '14px' } }, status));
    }

    // TV: no browser to open, so the TV shows a short code for plex.tv/link on a phone or computer.
    async onbSignInTV(right) {
      const code = h('div.link-code', '· · · ·');
      const status = h('p.muted', 'Getting a code…');
      const again = btn('Get a new code', { onclick: () => this.onboarding(1) });
      right.append(h('h1', 'Sign in with Plex'), h('p.onb-help', 'On your phone or computer, open the address below and type the code.'),
        h('div.link-url', 'plex.tv/link'), code, status, again);
      again.focus();
      const token = this.linkToken = Symbol();
      try {
        const pin = await this.plex.createPin(false);
        code.textContent = String(pin.code || '').toUpperCase().split('').join(' ');
        status.textContent = 'Waiting for you to enter the code…';
        const until = Date.now() + 14 * 60 * 1000;
        while (Date.now() < until && this.linkToken === token) {
          await new Promise(r => setTimeout(r, 2000));
          const t = await this.plex.checkPin(pin.id).catch(() => null);
          if (t && this.linkToken === token) {
            await this.saveToken('plex', t);
            this.plex.token = this.plex.accountToken = t;
            this.user = await this.plex.user();
            return this.onboarding(2);
          }
        }
        if (this.linkToken === token) status.textContent = 'The code expired. Get a new code.';
      } catch (e) {
        status.textContent = 'Sign-in failed: ' + e.message;
      }
    }

    async login(b, status) {
      b.disabled = true;
      try {
        const pin = await this.plex.createPin();
        sofa.openExternal(this.plex.authUrl(pin.code));
        status.textContent = 'Your browser opened. Sign in there, then come back here.';
        const until = Date.now() + 10 * 60 * 1000;
        while (Date.now() < until) {
          await new Promise(r => setTimeout(r, 2000));
          const token = await this.plex.checkPin(pin.id).catch(() => null);
          if (token) {
            await this.saveToken('plex', token);
            this.plex.token = this.plex.accountToken = token;
            this.user = await this.plex.user();
            return this.onboarding(2);
          }
        }
        status.textContent = 'Sign-in timed out. Try again.';
      } catch (e) {
        status.textContent = 'Sign-in failed: ' + e.message;
      }
      b.disabled = false;
    }

    async onbServers(right) {
      right.append(h('h1', 'Choose a server'), h('p.onb-help', 'Servers shared with your Plex account. Friends\' servers are listed first.'));
      const list = h('div', h('div.loading', 'Looking for servers…'));
      const cont = btn('Continue', { kind: 'primary', size: 'lg', onclick: () => this.onbConnect(cont) });
      cont.append(icon('arrow-right', { size: 18 }));
      right.append(list, h('p.muted.small', 'Server not listed? Ask the owner to share a library with your Plex account.'),
        h('div.onb-actions', btn('Back', { kind: 'ghost', onclick: () => this.onboarding(1) }), cont));
      let servers;
      try { servers = await this.plex.resources(); }
      catch (e) { list.replaceChildren(h('p.muted', 'Cannot load servers: ' + e.message)); return; }
      servers.sort((a, b) => (a.owned === b.owned ? a.name.localeCompare(b.name) : a.owned ? 1 : -1));
      if (!servers.length) { list.replaceChildren(h('p.muted', 'Your account has no access to a Plex server.')); return; }
      this.onb.servers = servers;
      this.onb.selected = this.onb.selected || (servers.find(s => s.clientIdentifier === this.settings.serverId) || servers[0]).clientIdentifier;
      const rows = servers.map(s => {
        const st = h('span', pill('Checking', '', { dot: true }));
        const detail = h('div.srv-detail', s.owned ? 'Your server' : `Shared by ${s.sourceTitle || 'a friend'}`);
        const row = h('div.srv', { onclick: () => { this.onb.selected = s.clientIdentifier; rows.forEach(r => r.classList.toggle('sel', r === row)); } },
          h('span.radio'), h('div.srv-icon', icon('server', { size: 20 })),
          h('div', { style: { flex: 1, minWidth: 0 } }, h('div.srv-name', s.name), detail), st);
        row.classList.toggle('sel', s.clientIdentifier === this.onb.selected);
        this.plex.probe(s).then(c => {
          const base = s.owned ? 'Your server' : `Shared by ${s.sourceTitle || 'a friend'}`;
          if (!c) { st.replaceChildren(pill('Offline')); row.classList.add('off'); detail.textContent = base; }
          else if (c.relay) { st.replaceChildren(pill('Relay', 'accent')); detail.textContent = `${base} · via Plex relay (limited speed)`; }
          else { st.replaceChildren(pill('Online', 'ok')); detail.textContent = `${base} · ${c.local ? 'local network' : 'direct connection'}`; }
        });
        return row;
      });
      list.replaceChildren(...rows);
    }

    async onbConnect(b) {
      const res = (this.onb.servers || []).find(s => s.clientIdentifier === this.onb.selected);
      if (!res) return;
      b.disabled = true;
      try {
        await this.connect(res);
      } catch (e) {
        b.disabled = false;
        return toast(e.message);
      }
      this.onboarding(3);
    }

    // ---------- Jellyfin: address, sign-in, libraries ----------
    jfOnboarding(step) {
      this.linkToken = null;   // stops the wait for a code of an earlier screen
      const left = h('div.onb-left', this.lockup(28), h('div.onb-tag', 'A clean player for your Jellyfin server.'),
        h('div.steps', JF_STEPS.map(([t, d], i) => {
          const n = i + 1;
          const detail = n === 1 && step > 1 && this.jfFound ? this.jfFound.serverName : n === 2 && step > 2 && this.user ? `Signed in as ${this.user.username}` : d;
          return h('div.step' + (n < step ? '.done' : n === step ? '.cur' : ''), h('div.step-dot', n < step ? icon('check', { size: 14, stroke: 3 }) : String(n)), h('div', h('div.step-t', t), h('div.step-d', detail)));
        })),
        h('div.onb-note', 'Buffer Zone is not affiliated with the Jellyfin project.'));
      const right = h('div.onb-right', h('div.onb-step', `Step ${step} of 3`));
      this.bare(h('div.onb', left, right));
      if (step === 1) this.jfAddress(right);
      else if (step === 2) this.jfSignIn(right);
      else this.onbLibraries(right);
    }

    jfField(props) { return h('div.modal.jf-field', h('input.text', { type: 'text', spellcheck: false, autocomplete: 'off', ...props })); }

    jfAddress(right) {
      const status = h('p.muted');
      const field = this.jfField({ value: this.settings.jellyfin?.url || '', placeholder: '192.168.1.10' });
      const input = field.firstChild;
      const go = async () => {
        if (!input.value.trim()) { input.focus(); return; }
        next.disabled = true;
        status.textContent = 'Looking for the server…';
        try {
          this.jfFound = await this.plex.find(input.value);
          return this.jfOnboarding(2);
        } catch (e) { status.textContent = `${e.message} Check the address, and that this device may reach the server.`; }
        next.disabled = false;
      };
      const next = btn('Continue', { kind: 'primary', size: 'lg', onclick: go });
      next.append(icon('arrow-right', { size: 18 }));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) go(); });
      right.append(h('h1', 'Find your Jellyfin server'), h('p.onb-help', 'Type the address of the computer that runs Jellyfin. The usual port, 8096, is added for you.'),
        field, status, h('div.onb-actions', btn('Use Plex instead', { kind: 'ghost', onclick: () => this.useBackend('plex') }), next));
      input.focus();
    }

    async jfSignIn(right) {
      const found = this.jfFound;
      const wait = this.linkToken = Symbol();
      const mine = () => this.linkToken === wait;
      const status = h('p.muted', 'One moment…');
      const body = h('div');
      right.append(h('h1', `Sign in to ${found.serverName}`), body, status);
      const back = () => btn('Back', { kind: 'ghost', onclick: () => this.jfOnboarding(1) });
      const done = async () => {
        await this.saveToken('jellyfin', this.plex.token);
        this.saveSettings({ jellyfin: this.plex.saved });
        await this.jfConnect();
        this.jfOnboarding(3);
      };
      const withPassword = () => {
        this.linkToken = null;
        const name = this.jfField({ placeholder: 'User name' }), pass = this.jfField({ type: 'password', placeholder: 'Password' });
        const go = async () => {
          ok.disabled = true;
          status.textContent = 'Signing in…';
          try { await this.plex.signInWithPassword(found, name.firstChild.value.trim(), pass.firstChild.value); return await done(); }
          catch (e) { status.textContent = e.status === 401 ? 'Wrong user name or password.' : 'Sign-in failed: ' + e.message; }
          ok.disabled = false;
        };
        const ok = btn('Sign in', { kind: 'primary', size: 'lg', onclick: go });
        pass.firstChild.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        status.textContent = '';
        body.replaceChildren(h('p.onb-help', 'Your password goes only to your Jellyfin server. The app does not save it.'), name, pass, h('div.onb-actions', back(), ok));
        name.firstChild.focus();
      };
      const quick = await this.plex.quickConnectOn(found.url);
      if (!mine()) return;
      if (!quick) return withPassword();
      try {
        const q = await this.plex.quickConnect(found.url);
        if (!mine()) return;
        const other = btn('Use a password', { onclick: withPassword });
        body.replaceChildren(h('p.onb-help', 'Open Jellyfin on your phone or computer. Click your user icon, then Quick Connect, and type this code.'),
          h('div.link-code', String(q.Code).split('').join(' ')), h('div.onb-actions', back(), other));
        other.focus();
        status.textContent = 'Waiting for you to enter the code…';
        const until = Date.now() + 9 * 60 * 1000;
        while (Date.now() < until && mine()) {
          await new Promise(r => setTimeout(r, 2000));
          if (!mine()) return;
          let ok = false;
          // An expired code gives 404. A short network fault is no reason to stop.
          try { ok = await this.plex.quickConnectDone(found.url, q.Secret); } catch (e) { if (e.status === 404) break; }
          if (!ok || !mine()) continue;
          this.linkToken = null;
          await this.plex.signInWithSecret(found, q.Secret);
          return await done();
        }
        if (!mine()) return;
        status.textContent = 'The code expired.';
        other.replaceWith(btn('Get a new code', { kind: 'primary', onclick: () => this.jfOnboarding(2) }));
      } catch (e) {
        status.textContent = 'Sign-in failed: ' + e.message;
      }
    }

    async startJellyfin() {
      if (!this.plex.saved || !this.plex.token) return this.jfOnboarding(1);
      this.bare(h('div.center', h('div.spinner'), h('p.muted', 'Connecting…')));
      try { await this.jfConnect(); }
      catch (e) {
        if (e.status === 401) {
          // The sign-in was removed on the server.
          await this.saveToken('jellyfin', null);
          this.plex.token = null;
          return this.jfOnboarding(1);
        }
        return this.showMessage(`Cannot reach ${this.plex.saved.serverName}`, 'Check that the server is on and that this device may reach it.', () => this.start(), 'plex');
      }
      this.enterApp();
    }

    async jfConnect() {
      await this.plex.connect();
      this.user = await this.plex.user();
      this.sections = await this.plex.sections();
      this.homeUsers = [];
      // Jellyfin itself applies the limits of its users.
      this.profile = { id: this.user.id, title: this.user.username, admin: true };
    }

    onbLibraries(right) {
      right.append(h('h1', 'Pick libraries'), h('p.onb-help', `Libraries on ${this.plex.server.name}. Hidden libraries do not show in the app. You can change this later in Settings.`));
      const card = h('div.s-card', h('div.s-checks', this.sections.map(sec => S.checkEl(!this.settings.hiddenLibraries.includes(sec.key), sec.title, (on) => {
        const hidden = new Set(this.settings.hiddenLibraries);
        if (on) hidden.delete(sec.key); else hidden.add(sec.key);
        this.saveSettings({ hiddenLibraries: [...hidden] });
      }))));
      const cont = btn('Continue', { kind: 'primary', size: 'lg', onclick: () => (this.homeUsers.length > 1 ? this.onboarding(4) : this.enterApp()) });
      cont.append(icon('arrow-right', { size: 18 }));
      right.append(card, h('div.onb-actions', this.isJellyfin ? h('span') : btn('Back', { kind: 'ghost', onclick: () => this.onboarding(2) }), cont));
    }

    onbProfiles(right) {
      right.append(h('h1', 'Choose profile'), h('p.onb-help', 'Plex Home users on your account. Each profile has its own watch history.'));
      right.append(this.profileTiles());
    }

    // ---------- server ----------
    async reconnect() {
      this.bare(h('div.center', h('div.spinner'), h('p.muted', 'Connecting…')));
      let servers;
      try { servers = await this.plex.resources(); }
      catch (e) { return this.showMessage('Cannot load servers', e.message, () => this.reconnect()); }
      const saved = servers.find(s => s.clientIdentifier === this.settings.serverId);
      if (!saved) return this.onboarding(2);
      try { await this.connect(saved); }
      catch (e) { return this.showMessage('Cannot connect', e.message, () => this.onboarding(2)); }
      // Profiles: ask "Who's watching?" when the account has Plex Home users.
      const last = this.homeUsers.find(u => u.id === this.settings.profileId);
      if (this.homeUsers.length > 1 && (!last || last.protected || !last.admin)) return this.showProfiles();
      this.enterApp();
    }

    async connect(resource) {
      await this.plex.connect(resource);
      this.saveSettings({ serverId: resource.clientIdentifier });
      this.sections = await this.plex.sections();
      this.homeUsers = await this.plex.homeUsers().catch(() => []);
      if (!this.profile) this.profile = this.homeUsers.find(u => u.admin) || { id: this.user.id, title: this.user.username, admin: true };
    }

    enterApp() {
      document.body.classList.remove('bare');
      this.buildRail();
      this.history = [];
      this.go('home', {}, { root: true });
      this.loadWatchlist();
    }

    // ---------- profiles & parental rules ----------
    // Managed Plex Home users get the default rules until the admin changes them.
    get rules() {
      if (!this.profile || this.profile.admin) return null;
      const saved = this.settings.profileRules?.[this.profile.id];
      if (saved) return { ...S.DEFAULT_RULES, ...saved };
      return this.profile.restricted ? S.DEFAULT_RULES : null;
    }
    sectionAllowed(key) {
      const r = this.rules;
      return !r || !r.libraries || r.libraries.includes(String(key));
    }
    itemAllowed(item) {
      const r = this.rules;
      if (!r) return true;
      if (item.librarySectionID && !this.sectionAllowed(item.librarySectionID)) return false;
      if (!r.restrict) return true;
      const rating = item.contentRating || item.grandparentContentRating;
      const age = ageOf(rating);
      if (age === null) return r.unrated !== 'hide';
      return age <= Number(r.maxAge ?? 12);
    }
    allow(items) { return (items || []).filter(i => this.itemAllowed(i)); }
    get multiviewAllowed() { const r = this.rules; return !r || !!r.multiview; }

    visibleSections() {
      return (this.sections || []).filter(s => !this.settings.hiddenLibraries.includes(s.key) && this.sectionAllowed(s.key));
    }
    groups() {
      const secs = this.visibleSections();
      const kids = secs.filter(s => /kid/i.test(s.title));
      return {
        movie: secs.filter(s => s.type === 'movie' && !kids.includes(s)),
        show: secs.filter(s => s.type === 'show' && !kids.includes(s)),
        kids
      };
    }

    // ---------- watchlist & pins ----------
    // Callers at the same time share one request, so they all get the same item objects.
    loadWatchlist() {
      if (this.wlLoading) return this.wlLoading;
      this.wlLoading = (async () => {
        try {
          this.watchlist = await this.plex.watchlist();
          this.watchGuids = new Set(this.watchlist.map(w => w.guid));
        } catch (e) {
          sofa.log('watchlist failed', String(e));
          this.watchlist = [];
          this.watchGuids = new Set();
        }
        return this.watchlist;
      })().finally(() => { this.wlLoading = null; });
      return this.wlLoading;
    }
    inWatchlist(item) { return !!(item?.guid && this.watchGuids?.has(item.guid)); }
    async toggleWatchlist(item) {
      if (!this.plex.canWatchlist(item)) return toast('This title cannot be added to the watchlist.');
      try {
        if (this.inWatchlist(item)) {
          await this.plex.removeFromWatchlist(item.guid);
          this.watchGuids.delete(item.guid);
          toast('Removed from watchlist');
        } else {
          await this.plex.addToWatchlist(item.guid);
          this.watchGuids.add(item.guid);
          toast('Added to watchlist');
        }
        this.watchlist = null;
      } catch (e) { toast('Watchlist failed: ' + e.message); }
    }
    // Pins of Plex and Jellyfin are kept apart: `srv` is set on the Jellyfin ones.
    pins() { return (this.settings.pinned || []).filter(p => (p.srv === 'jellyfin') === this.isJellyfin); }
    isPinned(item) { return this.pins().some(p => p.key === String(item.ratingKey)); }
    togglePin(item) {
      const list = (this.settings.pinned || []).filter(p => p.key !== String(item.ratingKey));
      if (list.length === (this.settings.pinned || []).length) list.push({ key: String(item.ratingKey), title: item.title, type: item.type, ...(this.isJellyfin ? { srv: 'jellyfin' } : {}) });
      this.saveSettings({ pinned: list });
      toast(this.isPinned(item) ? 'Pinned to the sidebar' : 'Unpinned');
      this.buildRail();
    }

    // ---------- icon rail ----------
    buildRail() {
      const g = this.groups();
      const lastLib = (type, list) => {
        const id = this.settings.lastLibrary?.[type];
        return list.find(s => s.key === id)?.key || list[0]?.key;
      };
      const item = (name, label, key, onclick) => {
        const el = h('button.rail-item', { title: label, onclick }, icon(name, { size: 18 }));
        el.dataset.key = key;
        return el;
      };
      const items = [
        item('house', 'Home', 'home', () => this.go('home', {}, { root: true })),
        item('search', 'Search (Ctrl+F)', 'search', () => this.palette.open()),
        g.movie.length ? item('film', 'Movies', 'movie', () => this.go('library', { id: lastLib('movie', g.movie) }, { root: true })) : null,
        g.show.length ? item('tv', 'Series', 'show', () => this.go('library', { id: lastLib('show', g.show) }, { root: true })) : null,
        g.kids.length ? item('smile', 'Kids', 'kids', () => this.go('library', { id: lastLib('kids', g.kids) }, { root: true })) : null,
        item('bookmark', 'Watchlist', 'watchlist', () => this.go('watchlist', {}, { root: true })),
        this.multiviewAllowed ? item('layout-grid', 'Multi-view', 'multiview', () => this.multiview.open()) : null
      ];
      const pins = this.pins().map(p => item('pin', p.title, 'pin:' + p.key, () => this.open({ ratingKey: p.key, type: p.type })));
      const name = this.profile?.title || this.user?.username || '?';
      this.rail.replaceChildren(...[
        h('div.rail-logo', { title: 'Home', onclick: () => this.go('home', {}, { root: true }) }, h('img', { src: 'assets/logo-mark.svg', alt: 'Buffer Zone' })),
        ...items,
        pins.length ? h('div.rail-div') : null,
        h('div.rail-pins', pins),
        h('div.spacer'),
        item('settings', 'Settings', 'settings', () => this.go('settings', {}, { root: true })),
        h('div.rail-div'),
        h('button.avatar', { title: `${name} · switch profile`, onclick: () => (this.homeUsers.length > 1 ? this.showProfiles() : this.go('settings', { page: 'account' }, { root: true })) }, name[0].toUpperCase())
      ].filter(Boolean));
      this.markRail();
    }

    markRail() {
      const cur = this.current;
      let key = cur?.name;
      if (cur?.name === 'library') {
        const sec = this.sections?.find(s => s.key === cur.args.id);
        key = sec && /kid/i.test(sec.title) ? 'kids' : sec?.type;
      } else if (cur && ['show', 'movie', 'collection'].includes(cur.name) && this.isPinned({ ratingKey: cur.args.key })) {
        key = 'pin:' + cur.args.key;
      }
      for (const el of this.rail.querySelectorAll('.rail-item')) el.classList.toggle('active', el.dataset.key === key);
    }

    // ---------- navigation ----------
    go(name, args = {}, { replace = false, root = false } = {}) {
      // Leaving the settings opened from the player (other than with Back) forgets the video to return to.
      if (root || name !== 'settings') this.resumeAfter = null;
      if (root) this.history = [];
      else if (this.current && !replace) this.history.push({ ...this.current, scroll: this.main.scrollTop });
      this.current = { name, args };
      this.render();
    }

    back() {
      const resume = this.current?.name === 'settings' ? this.resumeAfter : null;
      this.resumeAfter = null;
      const prev = this.history.pop();
      if (!prev) return;
      this.current = prev;
      this.render(prev.scroll);
      // Settings opened from the player: Back continues the video.
      if (resume) this.player.play(resume.item, resume.opts);
    }

    async render(scroll = 0) {
      const { name, args } = this.current;
      this.markRail();
      this.homeKeys = null;
      const token = (this.renderToken = Symbol());
      const view = h('div.view');
      this.main.replaceChildren(view);
      this.main.scrollTop = 0;
      try {
        await S.views[name].call(this, view, args, () => token === this.renderToken);
        if (scroll) requestAnimationFrame(() => { this.main.scrollTop = scroll; });
      } catch (e) {
        sofa.log('view error', name, String(e?.stack || e));
        if (token === this.renderToken) view.replaceChildren(h('div.empty', h('h2', 'Something went wrong'), h('p.muted', e.message), btn('Try again', { onclick: () => this.render() })));
      }
    }

    backButton(label) {
      if (!this.history.length) return null;
      return label
        ? btn(label, { kind: 'ghost', icon: 'arrow-left', onclick: () => this.back() })
        : S.iconBtn('arrow-left', { title: 'Back (Backspace)', cls: 'boxed', onclick: () => this.back() });
    }

    open(item) {
      if (item.type === 'movie') this.go('movie', { key: item.ratingKey });
      else if (item.type === 'show') this.go('show', { key: item.ratingKey });
      else if (item.type === 'season') this.go('show', { key: item.parentRatingKey, season: item.ratingKey });
      else if (item.type === 'episode') this.go('show', { key: item.grandparentRatingKey, season: item.parentRatingKey, focus: item.ratingKey });
      else if (item.type === 'collection') this.go('collection', { key: item.ratingKey });
    }

    onPlayerExit() {
      if (this.current && !document.body.classList.contains('bare')) this.render(this.main.scrollTop);
    }

    // ---------- playback ----------
    // A series or season resolves to its next episode.
    async resolvePlayable(item) {
      if (item.type !== 'show' && item.type !== 'season') return item;
      const leaves = await this.plex.allLeaves(item.type === 'show' ? item.ratingKey : item.parentRatingKey).catch(() => []);
      const eps = item.type === 'season' ? leaves.filter(e => e.parentRatingKey === item.ratingKey) : leaves;
      return eps.find(e => e.viewOffset && !e.viewCount) || eps.find(e => !e.viewCount) || eps[0] || null;
    }

    async play(item, { resume = true, ...opts } = {}) {
      item = await this.resolvePlayable(item);
      if (!item) return toast('Nothing to play.');
      const startAt = resume && item.viewOffset ? item.viewOffset / 1000 : 0;
      this.player.play(item, { startAt, ...opts });
    }
  }

  S.App = App;
  window.addEventListener('DOMContentLoaded', () => {
    const app = new App();
    window.app = app;
    app.init().catch(e => {
      sofa.log('init error', String(e?.stack || e));
      app.showMessage('Start-up failed', e.message, () => location.reload());
    });
  });
})();
