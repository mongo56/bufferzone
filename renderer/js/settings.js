// Settings view with a sub-nav: playback, languages, subtitle style, libraries, profiles, parental controls, account.
(function () {
  const S = window.Sofa;
  const { h, btn, pill, toast, selectEl, switchEl, checkEl, LANGUAGES, QUALITY } = S;

  const PAGES = [
    ['playback', 'Playback'], ['languages', 'Languages'], ['style', 'Subtitle style'], ['libraries', 'Libraries'],
    ['profiles', 'Profiles'], ['parental', 'Parental controls'], ['account', 'Account']
  ];
  const AGES = [['7', '7 · TV-Y7'], ['12', '12 · TV-PG, PG'], ['13', '13 · PG-13'], ['14', '14 · TV-14'], ['16', '16'], ['17', '17 · R, TV-MA']];

  const SUB_COLORS = [['#ffffff', 'White'], ['#fff35c', 'Yellow'], ['#9fe8ff', 'Light blue'], ['#c8ffc8', 'Light green'], ['#bebebe', 'Light gray (HDR, OLED)']];
  // Hex <-> HSL (h 0–360, s and l 0–100) for the custom subtitle colour.
  function hexToHsl(hex) {
    const n = parseInt(String(hex || '#ffffff').slice(1), 16) || 0;
    const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    let hue = 0;
    if (d) hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const sat = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    return [Math.round((hue * 60 + 360) % 360), Math.round(sat * 100), Math.round(l * 100)];
  }
  function hslToHex(hue, sat, l) {
    sat /= 100; l /= 100;
    const k = (n) => (n + hue / 30) % 12, a = sat * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
    return '#' + [f(0), f(8), f(4)].map(x => x.toString(16).padStart(2, '0')).join('');
  }

  const row = (label, hint, control) => h('div.s-row', h('div', h('div.s-label', label), hint ? h('div.s-hint', hint) : null), control);
  const card = (...rows) => h('div.s-card', ...rows);

  S.views.settings = async function (view, args) {
    const page = args.page || 'playback';
    const s = this.settings;
    const set = (patch) => this.saveSettings(patch);
    // Profiles and parental controls are those of Plex Home; Jellyfin has its own users and limits on the server.
    const nav = h('div.subnav', PAGES.filter(p => !this.isJellyfin || !['profiles', 'parental'].includes(p[0])).map(([k, l]) => h('button' + (k === page ? '.active' : ''), { onclick: () => this.go('settings', { page: k }, { replace: true }) }, l)));
    const body = h('div.s-page');
    view.append(h('div.page-head', h('h1', 'Settings')), h('div.settings', nav, body));
    const title = PAGES.find(p => p[0] === page)[1];

    if (page === 'playback') {
      body.append(h('h2', title), h('p.muted', 'Direct Play sends the original file. If the file cannot play, the app switches to a converted stream.'),
        card(
          row('Default quality', 'You can also change it in the player.', selectEl(QUALITY.map(q => [q.id, q.label]), s.quality, (v) => set({ quality: v }))),
          sofa.tv && !this.plex.canBoost ? null : row('Volume boost', 'Makes quiet titles louder. A limiter stops loud parts from distorting. Also in the player, under Audio.',
            selectEl([[100, 'Off (100%)'], [150, '150%'], [200, '200%'], [300, '300%']], s.audioBoost || 100, (v) => set({ audioBoost: Number(v) }))),
          row('Play the next episode automatically', null, switchEl(s.autoPlayNext, (v) => set({ autoPlayNext: v }))),
          row('Countdown before next episode', null, selectEl([[5, '5 seconds'], [10, '10 seconds'], [15, '15 seconds'], [30, '30 seconds']], s.nextCountdown, (v) => set({ nextCountdown: Number(v) }))),
          row('Skip back', 'Left arrow and the back button in the player.', selectEl([[5, '5 seconds'], [10, '10 seconds'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute']], s.skipBack || 10, (v) => set({ skipBack: Number(v) }))),
          row('Skip forward', 'Right arrow and the forward button in the player.', selectEl([[10, '10 seconds'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute'], [120, '2 minutes']], s.skipForward || 30, (v) => set({ skipForward: Number(v) })))),
        card(
          row('Skip intros automatically', null, switchEl(s.autoSkipIntro, (v) => set({ autoSkipIntro: v }))),
          row('Skip credits automatically', 'Goes to the next episode.', switchEl(s.autoSkipCredits, (v) => set({ autoSkipCredits: v })))));
    }

    else if (page === 'languages') {
      const n = Object.keys(s.seriesPrefs || {}).length;
      body.append(h('h2', title), h('p.muted', 'For each series, the app remembers the audio and subtitles you select in the player.'),
        card(
          row('Preferred audio language', null, selectEl(LANGUAGES, s.audioLang, (v) => set({ audioLang: v }))),
          row('Subtitle language', null, selectEl(LANGUAGES, s.subtitleLang, (v) => set({ subtitleLang: v }))),
          row('Show subtitles', null, selectEl([['auto', 'When audio is in another language'], ['always', 'Always'], ['off', 'Never']], s.subtitleMode, (v) => set({ subtitleMode: v })))),
        n ? card(row(`${n} series with remembered tracks`, null, btn('Forget all', { size: 'sm', onclick: () => { set({ seriesPrefs: {} }); toast('Cleared'); this.render(); } }))) : null);
    }

    else if (page === 'style') {
      const previewEl = h('div.subs');
      const preview = new S.Subtitles.SubtitleOverlay(previewEl, () => 1);
      const restyle = (patch) => { set(patch); preview.applyStyle(this.settings); };
      preview.applyStyle(s);
      preview.setCues([{ start: 0, end: 5, html: 'This is how your subtitles look.<br><i>Č, š, ž, đ and ć work too.</i>' }]);
      const range = (key, min, max, step) => h('input', { type: 'range', min, max, step, value: s[key], oninput: (e) => restyle({ [key]: +e.target.value }) });
      // Colour: a preset, or "Custom…" with hue, saturation and brightness sliders.
      const isPreset = (c) => SUB_COLORS.some(p => p[0] === String(c).toLowerCase());
      const swatch = h('span.swatch', { style: { background: s.subtitleColor } });
      const hsl = hexToHsl(s.subtitleColor);
      const applyHsl = () => { const hex = hslToHex(+hueR.value, +satR.value, +litR.value); swatch.style.background = hex; restyle({ subtitleColor: hex }); };
      // Step 5: one remote key press moves 5 (the full hue circle is 72 presses).
      const slider = (min, max, value) => h('input', { type: 'range', min, max, step: 5, value, oninput: applyHsl });
      const hueR = slider(0, 355, hsl[0]), satR = slider(0, 100, hsl[1]), litR = slider(20, 100, Math.max(20, hsl[2]));
      const customRows = h('div.s-sub', row('Hue', 'The colour tone. Raise the saturation to see it.', hueR), row('Saturation', '0% is gray, 100% is full colour.', satR), row('Brightness', null, litR));
      if (isPreset(s.subtitleColor)) customRows.style.display = 'none';
      const colorSel = selectEl(SUB_COLORS.concat([['custom', 'Custom…']]), isPreset(s.subtitleColor) ? s.subtitleColor : 'custom', (v) => {
        customRows.style.display = v === 'custom' ? '' : 'none';
        if (v === 'custom') return applyHsl();
        swatch.style.background = v;
        restyle({ subtitleColor: v });
        [hueR.value, satR.value, litR.value] = hexToHsl(v);
      });
      body.append(h('h2', title), h('p.muted', 'Applies to text subtitles. Image subtitles are part of the video and keep their own look.'),
        h('div.preview', previewEl),
        card(
          row('Size', null, range('subtitleSize', 60, 200, 10)),
          row('Color', null, h('div.color-ctl', swatch, colorSel)),
          customRows,
          row('Opacity', null, selectEl([[100, '100%'], [90, '90%'], [80, '80%'], [70, '70%'], [60, '60%'], [50, '50%']], s.subtitleOpacity || 100, (v) => restyle({ subtitleOpacity: Number(v) }))),
          row('Background', null, selectEl([['shadow', 'Outline and shadow'], ['box', 'Dark box'], ['none', 'None']], s.subtitleBackground, (v) => restyle({ subtitleBackground: v }))),
          row('Distance from bottom', null, range('subtitlePosition', 2, 30, 1))));
    }

    else if (page === 'libraries') {
      body.append(h('h2', title), h('p.muted', 'Hidden libraries do not show on the home screen, in the sidebar or in search.'),
        card(h('div.s-checks', this.sections.map(sec => checkEl(!s.hiddenLibraries.includes(sec.key), sec.title, (on) => {
          const hidden = new Set(this.settings.hiddenLibraries);
          if (on) hidden.delete(sec.key); else hidden.add(sec.key);
          set({ hiddenLibraries: [...hidden] });
          this.buildRail();
        })))));
    }

    else if (page === 'profiles') {
      body.append(h('h2', title), h('p.muted', 'Profiles are the Plex Home users of your account. Each profile has its own watch history and watchlist.'));
      if (this.homeUsers.length > 1) {
        body.append(card(...this.homeUsers.map(u => row(u.title, u.admin ? 'Admin' : u.restricted ? 'Managed' : u.guest ? 'Guest' : 'Member',
          this.profile?.id === u.id ? pill('Current', 'accent') : btn('Switch', { size: 'sm', onclick: () => this.switchProfile(u) })))),
          btn('Manage profiles on plex.tv', { icon: 'users', onclick: () => sofa.openExternal('https://app.plex.tv/desktop/#!/settings/manage-home') }));
      } else {
        body.append(card(row('No Plex Home users', 'Add users to your Plex Home on plex.tv. Then they show here and on start-up.', btn('Open plex.tv', { size: 'sm', onclick: () => sofa.openExternal('https://app.plex.tv/desktop/#!/settings/manage-home') }))));
      }
    }

    else if (page === 'parental') {
      const admin = this.homeUsers.find(u => u.admin);
      const managed = this.homeUsers.filter(u => !u.admin);
      body.append(h('h2', title), h('p.muted', `Managed profiles see only what is allowed here. ${admin ? admin.title : 'The admin profile'} is the admin profile and has no limits.`));
      if (!managed.length) {
        body.append(card(row('No managed profiles', 'Your Plex Home has no other users. Add them on plex.tv first.', null)));
      } else if (this.profile && !this.profile.admin) {
        body.append(card(row('Admin only', 'Switch to the admin profile to change parental controls.', null)));
      } else {
        const sel = managed.find(u => u.id === Number(args.who)) || managed[0];
        const rules = { ...S.DEFAULT_RULES, ...(s.profileRules?.[sel.id] || {}) };
        const save = (patch) => { Object.assign(rules, patch); set({ profileRules: { ...(this.settings.profileRules || {}), [sel.id]: rules } }); };
        const libs = rules.libraries || this.sections.map(x => x.key);
        body.append(
          h('div.tabs', { style: { marginBottom: '14px' } }, managed.map(u => h('button.tab' + (u === sel ? '.active' : ''), { onclick: () => this.go('settings', { page, who: u.id }, { replace: true }) }, S.icon('shield', { size: 13 }), u.title))),
          card(
            row('Restrict content', 'Hide titles above the rating below.', switchEl(rules.restrict, (v) => save({ restrict: v }))),
            row('Highest allowed rating', null, selectEl(AGES, rules.maxAge, (v) => save({ maxAge: Number(v) }))),
            row('Unrated titles', 'Home videos and titles without a rating.', selectEl([['hide', 'Hide'], ['show', 'Show']], rules.unrated, (v) => save({ unrated: v })))),
          card(h('div.s-row', h('div.s-label', 'Libraries')), h('div.s-checks', { style: { paddingTop: 0 } }, this.sections.map(sec => checkEl(libs.includes(sec.key), sec.title, (on) => {
            const set2 = new Set(rules.libraries || this.sections.map(x => x.key));
            if (on) set2.add(sec.key); else set2.delete(sec.key);
            save({ libraries: [...set2] });
          })))),
          card(
            row('Require admin PIN to leave this profile', 'Applies to profile switch and sign out.', switchEl(rules.pinToLeave, (v) => save({ pinToLeave: v }))),
            row('Allow Multi-view', null, switchEl(rules.multiview, (v) => save({ multiview: v })))));
      }
    }

    else if (page === 'account') {
      const srv = this.plex.server;
      const signOut = async () => {
        const r = this.rules;
        if (r?.pinToLeave) return toast('Switch to the admin profile to sign out.');
        if (this.isJellyfin) {
          await this.plex.signOut();
          await this.saveToken('jellyfin', null);
          this.plex.token = null;
          this.profile = null;
          return this.onboarding(1);
        }
        await this.saveToken('plex', null);
        this.saveSettings({ serverId: null, profileId: null });
        this.plex.token = this.plex.accountToken = null;
        this.profile = null;
        this.onb = null;
        this.onboarding(1);
      };
      // Version row: Check for updates turns into Download when GitHub has a newer release.
      const RELEASES = 'https://github.com/dkrb56/bufferzone/releases/latest';
      const download = (v) => {
        if (!sofa.canSelfUpdate) return btn(`Download ${v}`, { size: 'sm', kind: 'primary', onclick: () => sofa.openExternal(RELEASES) });
        // Installed Windows app: confirm, download, then the installer runs and the app starts again.
        const b = btn(`Update to ${v}`, { size: 'sm', kind: 'primary', onclick: async () => {
          if (!await S.askConfirm(`Update to ${v}?`, 'The app downloads the update, closes and starts again. Your settings and sign-in stay.', 'Update')) return;
          b.disabled = true;
          b.textContent = 'Downloading…';
          sofa.onUpdateProgress((pct) => { b.textContent = `Downloading ${pct}%`; });
          try {
            await sofa.downloadUpdate();
            b.textContent = 'Installing…';
            await sofa.installUpdate();
          } catch (e) {
            sofa.log('update failed', String(e));
            toast('Could not update. Opening the download page.');
            sofa.openExternal(RELEASES);
            b.disabled = false;
            b.textContent = `Update to ${v}`;
          }
        } });
        return b;
      };
      const check = btn('Check for updates', { size: 'sm', onclick: async () => {
        check.disabled = true;
        check.textContent = 'Checking…';
        try {
          const v = await this.checkUpdate();
          if (v) { const d = download(v); check.replaceWith(d); d.focus(); return; }
          toast(`You have the newest version (${sofa.version}).`);
        } catch (e) { toast('Could not check for updates. Try again later.'); }
        check.disabled = false;
        check.textContent = 'Check for updates';
        check.focus();
      } });
      const updateCtl = h('div.color-ctl', h('span.s-value', sofa.version || ''), this.updateVersion ? download(this.updateVersion) : check);
      body.append(h('h2', title),
        card(
          row('Signed in as', this.user?.username || this.user?.email || '', btn('Sign out', { size: 'sm', icon: 'log-out', onclick: signOut })),
          row('Profile', this.profile?.title || '', this.homeUsers.length > 1 ? btn('Switch profile', { size: 'sm', onclick: () => this.showProfiles() }) : null),
          row('Server', `${srv.name} · ${srv.relay ? 'Plex relay' : srv.local ? 'local network' : 'direct internet'}`, this.isJellyfin ? null : btn('Switch server', { size: 'sm', onclick: () => { this.onb = null; this.onboarding(2); } })),
          this.rules?.pinToLeave ? null : row('Kind of server', `Now: ${this.isJellyfin ? 'Jellyfin' : 'Plex'}. Your sign-in stays when you change.`,
            btn(this.isJellyfin ? 'Use Plex' : 'Use Jellyfin', { size: 'sm', onclick: () => this.useBackend(this.isJellyfin ? 'plex' : 'jellyfin') }))),
        card(
          row('Version', `Buffer Zone for ${sofa.tv ? 'LG webOS' : 'Windows'}`, updateCtl),
          row('About', 'Buffer Zone · MIT License. Not affiliated with or endorsed by Plex Inc. or the Jellyfin project. "Plex" is a trademark of Plex Inc.',
            btn('Open-source licenses', { size: 'sm', onclick: () => sofa.openExternal('https://github.com/dkrb56/bufferzone/blob/main/THIRD_PARTY_NOTICES.txt') }))));
    }
  };
})();
