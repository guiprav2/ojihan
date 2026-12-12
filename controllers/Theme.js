// In-app dark mode. Adds/removes the `dark` class on <html> and loads the
// theme overrides; the choice is remembered in localStorage.
export default class Theme {
  state = { dark: false };

  actions = {
    init: () => {
      let dark = false;
      try { dark = localStorage.getItem('ojihan-theme') === 'dark'; } catch {}
      try {
        let q = new URLSearchParams(location.search).get('theme');
        if (q === 'dark' || q === 'light') {
          dark = q === 'dark';
          localStorage.setItem('ojihan-theme', q);
        }
      } catch {}
      this.load(true);
      this.apply(dark);
    },

    toggle: () => {
      this.apply(!this.state.dark);
      try { localStorage.setItem('ojihan-theme', this.state.dark ? 'dark' : 'light'); } catch {}
    },
  };

  load() {
    if (document.querySelector('link[data-ojihan-theme]')) return;
    let base = globalThis.wfProjectUrl?.('media/theme.css') || ((globalThis.rootPrefix || '/').replace(/\/$/, '') + '/media/theme.css');
    let link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = base;
    link.dataset.ojihanTheme = '';
    document.head.append(link);
  }

  apply(dark) {
    this.state.dark = !!dark;
    document.documentElement.classList.toggle('dark', this.state.dark);
    globalThis.d?.update();
  }
}
