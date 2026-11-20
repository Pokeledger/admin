import { artworkUrl, validatedSets, validSetId } from './catalog.ts';
import type { CatalogCard, CatalogSet, CatalogPage } from './catalog.ts';
type Api = (path: string) => Promise<Record<string, unknown>>;
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', value?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.className = className; if (value !== undefined) node.textContent = value; return node;
};
const formatDate = (value: string | null) => {
  if (!value) return 'Date inconnue';
  const date = new Date(value + 'T12:00:00Z');
  return Number.isNaN(date.getTime()) ? 'Date inconnue' : date.toLocaleDateString('fr-CA', { month: 'short', year: 'numeric' });
};
function checkIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', 'm5 12 4 4L19 6'); svg.append(path); return svg;
}
function picture(card: CatalogCard, className = '') {
  const url = artworkUrl(card.imageSmall); if (!url) return null;
  const img = element('img', className); img.src = url; img.alt = card.name; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer'; img.addEventListener('error', () => img.remove(), { once: true }); return img;
}
export function createExplorer(api: Api) {
  const gallery = document.querySelector<HTMLElement>('#sets-gallery')!;
  const search = document.querySelector<HTMLInputElement>('#set-search')!;
  const more = document.querySelector<HTMLButtonElement>('#more-sets')!;
  const setDialog = document.querySelector<HTMLDialogElement>('#set-dialog')!;
  const grid = document.querySelector<HTMLElement>('#cards-grid')!;
  const cardDialog = document.querySelector<HTMLDialogElement>('#card-dialog')!;
  let checkpoint: unknown;
  let sets: CatalogSet[] = [];
  let signature = '';
  let loadedMetadata = false;
  let metadataLoading = false;
  let metadataError = '';
  let metadataRetryAfter = 0;
  let limit = 12;
  let activeSet: CatalogSet | undefined;
  let page = 1;
  let totalPages = 1;
  let cardQuery = '';
  let cardGeneration = 0;
  let heroSet = '';
  const covers = new Map<string, Promise<CatalogCard[]>>();
  const coverTasks: (() => Promise<void>)[] = [];
  let coverActive = 0;
  const pump = () => {
    while (coverActive < 3 && coverTasks.length) {
      const task = coverTasks.shift()!; coverActive++;
      void task().finally(() => { coverActive--; pump(); });
    }
  };
  function getCover(setId: string): Promise<CatalogCard[]> {
    let cached = covers.get(setId);
    if (!cached) {
      cached = new Promise(resolve => {
        coverTasks.push(async () => {
          try { const data = await api(`/api/catalog/cards?${new URLSearchParams({ setId, page: '1', pageSize: '3' })}`); resolve(Array.isArray(data.items) ? data.items as CatalogCard[] : []); }
          catch { resolve([]); }
        }); pump();
      }); covers.set(setId, cached);
    }
    return cached;
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const tile = entry.target as HTMLElement; const setId = tile.dataset.setId!;
      void getCover(setId).then(cards => {
        if (!tile.isConnected || tile.dataset.setId !== setId || !cards[0]) return;
        const img = picture(cards[0], 'set-cover');
        if (img) { img.alt = `Carte représentative : ${cards[0].name}`; tile.querySelector('.set-visual')!.append(img); }
      });
    }
  }, { rootMargin: '200px' });
  function updateHero(id: string) {
    if (heroSet === id) return; heroSet = id;
    void getCover(id).then(cards => {
      if (heroSet !== id) return;
      const art = document.querySelector('#hero-art')!;
      const images = cards.slice(0, 3).flatMap(card => { const img = picture(card, 'hero-card'); if (img) { img.loading = 'eager'; return [img]; } return []; });
      if (!images.length) return;
      art.querySelectorAll('.hero-card,.card-back').forEach(node => node.remove());
      art.append(...images);
    });
  }
  function render() {
    const all = validatedSets(checkpoint, sets);
    const matches = validatedSets(checkpoint, sets, search.value);
    document.querySelector('#validated-badge')!.textContent = String(all.length);
    const caption = document.querySelector('#gallery-caption')!;
    if (!checkpoint) caption.textContent = 'Choisissez une synchronisation pour retrouver ses extensions validées.';
    else caption.textContent = `${all.length.toLocaleString('fr-CA')} extensions validées. Ouvrez-en une pour parcourir ses cartes.`;
    observer.disconnect(); gallery.replaceChildren();
    if (!matches.length) {
      const empty = element('div', 'gallery-empty');
      empty.append(element('h3', '', search.value ? 'Aucune extension ne correspond.' : checkpoint ? 'Pas encore d’extension à explorer.' : 'Votre prochaine exploration commence ici.'));
      empty.append(element('p', '', metadataError || (search.value ? 'Essayez son nom ou son identifiant.' : 'Les extensions apparaissent après leur validation.')));
      gallery.append(empty);
    }
    for (const set of matches.slice(0, limit)) {
      const button = element('button', 'set-tile'); button.type = 'button'; button.dataset.setId = set.id; button.setAttribute('aria-label', `Parcourir ${set.name}, ${set.committedCards} cartes validées`);
      const visual = element('div', 'set-visual');
      visual.append(element('span', 'set-code-art', set.id.toUpperCase()));
      const badge = element('span', 'validated-pill'); badge.append(checkIcon(), document.createTextNode('Validée')); visual.append(badge);
      const body = element('div', 'set-body'); body.append(element('h3', '', set.metadataAvailable ? set.name : set.id));
      const meta = element('div', 'set-meta'); meta.append(element('span', '', set.id), element('span', 'dot-separator'), element('span', '', formatDate(set.releaseDate))); body.append(meta);
      const footer = element('div', 'set-footer'); const count = element('span'); count.append(element('strong', '', set.committedCards.toLocaleString('fr-CA')), document.createTextNode(' cartes')); footer.append(count, element('span', '', 'Parcourir')); body.append(footer);
      button.append(visual, body); button.addEventListener('click', () => openSet(set)); gallery.append(button); observer.observe(button);
    }
    more.hidden = matches.length <= limit;
    document.querySelector('#gallery-count')!.textContent = matches.length ? `${Math.min(limit, matches.length)} sur ${matches.length} extensions${search.value ? ' trouvées' : ''}` : '';
    if (metadataError && all.length) caption.textContent += ' Les noms des extensions sont temporairement indisponibles.';
    // La première extension de l’ordre du checkpoint sert uniquement à illustrer le catalogue.
    const firstId = checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint) ? Object.keys(checkpoint).find(validSetId) : undefined;
    if (firstId) updateHero(firstId);
  }
  async function loadMetadata() {
    if (metadataLoading || Date.now() < metadataRetryAfter) return; metadataLoading = true;
    try {
      const data = await api('/api/catalog/sets');
      if (!Array.isArray(data.items)) throw new Error('La liste des extensions est indisponible.');
      sets = (data.items as CatalogSet[]).filter(set => validSetId(set.id) && typeof set.name === 'string');
      loadedMetadata = true; metadataError = ''; render();
    } catch (error) { metadataRetryAfter = Date.now() + 10_000; metadataError = error instanceof Error ? error.message : 'Extensions indisponibles.'; render(); }
    finally { metadataLoading = false; }
  }
  function update(next: unknown) {
    checkpoint = next;
    const nextSignature = JSON.stringify(checkpoint ?? null);
    if (signature !== nextSignature) { signature = nextSignature; render(); }
    const known = new Set(sets.map(set => set.id));
    const missing = validatedSets(checkpoint, sets).some(set => !known.has(set.id));
    if (!loadedMetadata || missing) void loadMetadata();
  }
  function showSkeleton() { grid.replaceChildren(...Array.from({ length: 12 }, () => element('div', 'skeleton'))); }
  async function loadCards() {
    if (!activeSet) return;
    const current = ++cardGeneration;
    const setId = activeSet.id;
    showSkeleton();
    const previous = document.querySelector<HTMLButtonElement>('#previous-cards')!;
    const next = document.querySelector<HTMLButtonElement>('#next-cards')!;
    previous.disabled = true; next.disabled = true;
    document.querySelector('#cards-page')!.textContent = 'Chargement…';
    try {
      const params = new URLSearchParams({ setId, page: String(page), pageSize: '24' });
      if (cardQuery) params.set('name', cardQuery);
      const response = await api(`/api/catalog/cards?${params}`);
      if (current !== cardGeneration || !setDialog.open) return;
      const data = response as unknown as CatalogPage;
      if (!Array.isArray(data.items) || !Number.isFinite(data.total)) throw new Error('La réponse du catalogue est invalide.');
      grid.replaceChildren(); totalPages = Math.max(1, Math.ceil(data.total / 24));
      if (!data.items.length) grid.append(element('p', 'muted', cardQuery ? 'Aucune carte ne correspond à cette recherche.' : 'Aucune carte disponible dans cette extension.'));
      for (const card of data.items) {
        const button = element('button', 'tcg-card'); button.type = 'button'; button.setAttribute('aria-label', `Voir ${card.name}, carte ${card.number}`);
        const wrap = element('div', 'card-image-wrap'); wrap.append(element('span', 'image-fallback', 'Illustration indisponible'));
        const img = picture(card); if (img) wrap.append(img);
        button.append(wrap, element('strong', '', card.name), element('small', '', `Nº ${card.number} · ${card.rarity ?? 'Rareté inconnue'}`));
        button.addEventListener('click', () => openCard(card)); grid.append(button);
      }
      document.querySelector('#cards-page')!.textContent = `Page ${page} sur ${totalPages} · ${data.total.toLocaleString('fr-CA')} ${data.total === 1 ? 'carte' : 'cartes'}`;
      previous.disabled = page <= 1; next.disabled = page >= totalPages;
    } catch (error) {
      if (current !== cardGeneration) return;
      grid.replaceChildren(element('p', 'notice error', error instanceof Error ? error.message : 'Impossible de charger les cartes.'));
      document.querySelector('#cards-page')!.textContent = 'Réessayez avec « Rechercher ».';
    }
  }
  function openSet(set: CatalogSet) {
    activeSet = set; page = 1; cardQuery = '';
    document.querySelector<HTMLInputElement>('#card-search')!.value = '';
    document.querySelector('#set-dialog-title')!.textContent = set.name;
    document.querySelector('#set-dialog-meta')!.textContent = `${set.id} · ${set.printedTotal.toLocaleString('fr-CA')} cartes annoncées · ${formatDate(set.releaseDate)}`;
    if (!setDialog.open) setDialog.showModal();
    void loadCards();
  }
  function openCard(card: CatalogCard) {
    const container = document.querySelector('#card-detail')!; container.replaceChildren();
    const layout = element('div', 'card-detail-layout');
    const image = picture(card); if (image) { image.loading = 'eager'; layout.append(image); }
    else layout.append(element('div', 'gallery-empty', 'Illustration indisponible'));
    const info = element('div'); const title = element('h2', '', card.name); title.id = 'card-detail-title';
    info.append(element('span', 'rarity-pill', card.rarity ?? 'Rareté inconnue'), title, element('p', '', `${card.setName} · Nº ${card.number}`));
    const details = element('dl');
    for (const [label, value] of [
      ['Catégorie', card.supertype ?? 'Non renseignée'],
      ['Types', card.types?.length ? card.types.join(', ') : 'Non renseignés'],
      ['Pokédex', card.nationalPokedexNumbers?.length ? card.nationalPokedexNumbers.join(', ') : 'Non renseigné'],
      ['Évolution de', card.evolvesFrom ?? 'Non renseignée'],
      ['Finitions', card.availableFinishes?.length ? card.availableFinishes.join(', ') : 'Non renseignées'],
      ['Identifiant', card.id],
    ]) details.append(element('dt', '', label), element('dd', '', value));
    info.append(details); layout.append(info); container.append(layout);
    if (!cardDialog.open) cardDialog.showModal();
  }
  search.addEventListener('input', () => { limit = 12; render(); });
  more.addEventListener('click', () => { limit += 12; render(); });
  document.querySelector('#card-search-form')!.addEventListener('submit', event => { event.preventDefault(); page = 1; cardQuery = document.querySelector<HTMLInputElement>('#card-search')!.value.trim(); void loadCards(); });
  document.querySelector('#previous-cards')!.addEventListener('click', () => { if (page > 1) { page--; void loadCards(); } });
  document.querySelector('#next-cards')!.addEventListener('click', () => { if (page < totalPages) { page++; void loadCards(); } });
  setDialog.addEventListener('close', () => { cardGeneration++; });
  return { update, dispose: () => { observer.disconnect(); cardGeneration++; } };
}
