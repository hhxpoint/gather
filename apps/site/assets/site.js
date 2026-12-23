(() => {
  'use strict';

  const root = document.documentElement;

  // Theme toggle with safe persistence.
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const themeButtons = document.querySelectorAll('[data-theme-toggle]');
  const applyTheme = (theme) => {
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
      root.style.colorScheme = 'dark';
      if (themeMeta) themeMeta.setAttribute('content', '#1B1A18');
    } else {
      root.removeAttribute('data-theme');
      root.style.colorScheme = 'light';
      if (themeMeta) themeMeta.setAttribute('content', '#FAF8F4');
    }
    themeButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
    });
  };
  let savedTheme = null;
  try { savedTheme = window.localStorage.getItem('gather-site-theme'); } catch (_) { /* storage unavailable */ }
  applyTheme(savedTheme === 'dark' ? 'dark' : 'light');
  themeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { window.localStorage.setItem('gather-site-theme', next); } catch (_) { /* ignore */ }
    });
  });

  // Mobile drawer: close after navigation, outside click or Escape.
  const drawer = document.querySelector('[data-nav-drawer]');
  if (drawer) {
    const summary = drawer.querySelector('summary');
    drawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => { drawer.open = false; });
    });
    document.addEventListener('click', (event) => {
      if (drawer.open && !drawer.contains(event.target)) drawer.open = false;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && drawer.open) {
        drawer.open = false;
        if (summary) summary.focus();
      }
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 1080 && drawer.open) drawer.open = false;
    });
  }

  // Gallery filtering.
  const filterButtons = Array.from(document.querySelectorAll('[data-filter]'));
  const galleryGrid = document.getElementById('gallery-grid');
  const galleryCards = galleryGrid ? Array.from(galleryGrid.querySelectorAll('.g-card[data-cat]')) : [];
  const galleryCount = document.getElementById('gallery-count');
  let currentFilter = 'all';

  const cardToItem = (card) => {
    const btn = card.querySelector('.shot-btn[data-shot]');
    const img = btn ? btn.querySelector('img') : null;
    const kickerEl = card.querySelector('.g-kicker');
    const descEl = card.querySelector('.g-desc');
    return btn ? {
      id: btn.dataset.shot,
      src: btn.dataset.full || (img ? img.getAttribute('src') : ''),
      alt: img ? img.getAttribute('alt') || '' : '',
      title: btn.dataset.title || (card.querySelector('.g-title')?.textContent || btn.dataset.shot),
      kicker: kickerEl ? kickerEl.textContent : '0.3.0 实拍',
      desc: descEl ? descEl.textContent.trim() : '',
      btn,
      card
    } : null;
  };

  const allItems = [];
  const itemById = new Map();
  galleryCards.forEach((card) => {
    const item = cardToItem(card);
    if (item && !itemById.has(item.id)) {
      allItems.push(item);
      itemById.set(item.id, item);
    }
  });

  const getVisibleItems = () => galleryCards
    .filter((card) => !card.hidden)
    .map((card) => itemById.get(card.querySelector('.shot-btn')?.dataset.shot))
    .filter(Boolean);

  const applyFilter = (filter) => {
    let visible = 0;
    galleryCards.forEach((card) => {
      const show = filter === 'all' || card.dataset.cat === filter;
      card.hidden = !show;
      if (show) visible += 1;
    });
    filterButtons.forEach((btn) => {
      const active = btn.dataset.filter === filter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (galleryCount) galleryCount.textContent = `显示 ${visible} / ${galleryCards.length} 张`;
  };

  filterButtons.forEach((btn) => {
    btn.addEventListener('click', () => applyFilter(btn.dataset.filter || 'all'));
  });

  // Native dialog lightbox.
  const dialog = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbTitle = document.getElementById('lb-title');
  const lbKicker = document.getElementById('lb-kicker');
  const lbCount = document.getElementById('lb-count');
  const lbDesc = document.getElementById('lb-desc');
  const lbRaw = document.getElementById('lb-raw');
  let activeList = allItems;
  let activeIndex = 0;
  let lastTrigger = null;

  const preloadNeighbors = () => {
    if (!activeList.length) return;
    [1, -1].forEach((offset) => {
      const nextItem = activeList[(activeIndex + offset + activeList.length) % activeList.length];
      if (nextItem && nextItem.src) {
        const img = new Image();
        img.src = nextItem.src;
      }
    });
  };

  const renderSlide = () => {
    const item = activeList[activeIndex];
    if (!item) return;
    lbImg.src = item.src;
    lbImg.alt = item.alt || item.title;
    lbTitle.textContent = item.title;
    lbKicker.textContent = item.kicker;
    lbCount.textContent = `${activeIndex + 1} / ${activeList.length}`;
    lbDesc.textContent = item.desc;
    lbRaw.setAttribute('href', item.src);
    preloadNeighbors();
  };

  const stepSlide = (delta) => {
    if (!activeList.length) return;
    activeIndex = (activeIndex + delta + activeList.length) % activeList.length;
    renderSlide();
  };

  const closeLightbox = () => {
    if (dialog && dialog.open) dialog.close();
  };

  const openLightbox = (id, source, trigger) => {
    if (!dialog || typeof dialog.showModal !== 'function') return;
    if (source === 'gallery') {
      const visibleItems = getVisibleItems();
      const pos = visibleItems.findIndex((item) => item.id === id);
      if (pos >= 0) {
        activeList = visibleItems;
        activeIndex = pos;
      } else {
        activeList = allItems;
        activeIndex = Math.max(0, allItems.findIndex((item) => item.id === id));
      }
    } else {
      activeList = allItems;
      activeIndex = Math.max(0, allItems.findIndex((item) => item.id === id));
    }
    lastTrigger = trigger || document.activeElement;
    renderSlide();
    if (!dialog.open) dialog.showModal();
    const closeBtn = dialog.querySelector('[data-lb-close]');
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  };

  document.querySelectorAll('.shot-btn[data-shot]').forEach((btn) => {
    btn.addEventListener('click', () => openLightbox(btn.dataset.shot, btn.dataset.source || 'all', btn));
  });

  if (dialog) {
    dialog.querySelector('[data-lb-close]')?.addEventListener('click', closeLightbox);
    dialog.querySelector('[data-lb-prev]')?.addEventListener('click', () => stepSlide(-1));
    dialog.querySelector('[data-lb-next]')?.addEventListener('click', () => stepSlide(1));
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepSlide(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepSlide(1);
      }
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeLightbox();
    });
    dialog.addEventListener('close', () => {
      lbImg.removeAttribute('src');
      if (lastTrigger && lastTrigger.isConnected && typeof lastTrigger.focus === 'function') {
        lastTrigger.focus({ preventScroll: true });
      }
    });
  }

  // Copy buttons with clipboard API and textarea fallback.
  const liveRegion = document.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  document.body.appendChild(liveRegion);

  const fallbackCopy = (text) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  };

  document.querySelectorAll('.copy-btn[data-copy], .copy-btn[data-copy-target]').forEach((btn) => {
    const label = btn.querySelector('span') || btn;
    const original = label.textContent;
    let timer = null;
    btn.addEventListener('click', async () => {
      const target = btn.dataset.copyTarget ? document.querySelector(btn.dataset.copyTarget) : null;
      const text = btn.dataset.copy !== undefined ? btn.dataset.copy : (target ? target.textContent : '');
      if (!text) return;
      let ok = false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(text);
          ok = true;
        } catch (_) { ok = false; }
      }
      if (!ok) ok = fallbackCopy(text);
      label.textContent = ok ? '已复制' : '复制失败';
      btn.classList.toggle('copied', ok);
      liveRegion.textContent = ok ? '已复制到剪贴板' : '复制失败，请手动选择文本复制';
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        label.textContent = original;
        btn.classList.remove('copied');
      }, 1600);
    });
  });

  // Subtle active section indicator in desktop navigation.
  const navLinks = Array.from(document.querySelectorAll('.primary-nav a[href^="#"]'));
  if ('IntersectionObserver' in window && navLinks.length) {
    const linkFor = (id) => navLinks.find((link) => link.getAttribute('href') === `#${id}`);
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          navLinks.forEach((link) => {
            link.classList.remove('is-current');
            link.removeAttribute('aria-current');
          });
          const active = linkFor(entry.target.id);
          if (active) {
            active.classList.add('is-current');
            active.setAttribute('aria-current', 'location');
          }
        }
      });
    }, { rootMargin: '-20% 0px -65% 0px', threshold: 0 });
    navLinks.forEach((link) => {
      const section = document.querySelector(link.getAttribute('href'));
      if (section) observer.observe(section);
    });
  }
})();
