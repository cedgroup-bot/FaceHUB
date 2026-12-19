(() => {
  'use strict';
  let sequence = 0;
  let debounce = null;
  let currentQuery = '';
  let results = [];
  let nextOffset = 0;
  let hasMore = false;
  let loadingMore = false;
  const PAGE_SIZE = 30;
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function host() {
    const root = document.getElementById('menu-sub-friends');
    if (!root) return null;
    let panel = document.getElementById('fhf-global-results');
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'fhf-global-results';
      panel.style.cssText = 'padding:12px;background:#f0f2f5;color:#1c1e21';
      const tabs = root.querySelector('.tabs');
      if (tabs) tabs.insertAdjacentElement('afterend', panel);
      else root.appendChild(panel);
    }
    return panel;
  }
  function showMessage(message) {
    const panel = host();
    if (panel) panel.innerHTML = '<div style="background:white;border-radius:12px;padding:14px;font-size:13px">' + esc(message) + '</div>';
  }
  function renderResults(rows, query, append) {
    const panel = host();
    if (!panel || currentQuery !== query) return;
    results = append ? results.concat(rows) : rows.slice();
    hasMore = !!rows.hasMore;
    nextOffset = Number(rows.nextOffset || (nextOffset + rows.length));
    if (!results.length) { showMessage('No people found. Try another full name or username.'); return; }
    panel.innerHTML = '<div style="font-weight:800;font-size:15px;margin:0 0 9px">People on FaceHUB</div>' + results.map(person => {
      const name = esc(person.display_name || 'FaceHUB member');
      const username = person.username ? '@' + esc(person.username) : '';
      const relation = person.relationship || { status: 'none' };
      const action = relation.status === 'accepted' ? '<button disabled style="border:0;border-radius:8px;padding:9px 11px;background:#e4e6eb;color:#1c1e21;font-weight:800;font-size:11px">Friends</button>' :
        relation.status === 'pending' && relation.direction === 'outgoing' ? '<button disabled style="border:0;border-radius:8px;padding:9px 11px;background:#e4e6eb;color:#1c1e21;font-weight:800;font-size:11px">Request Sent</button>' :
        relation.status === 'pending' && relation.direction === 'incoming' ? '<button data-accept="' + esc(relation.request_id) + '" style="border:0;border-radius:8px;padding:9px 11px;background:#0866ff;color:white;font-weight:800;font-size:11px">Accept</button>' :
        '<button data-add="' + esc(person.id) + '" style="border:0;border-radius:8px;padding:9px 11px;background:#0866ff;color:white;font-weight:800;font-size:11px">Add Friend</button>';
      const avatar = person.avatar_url
        ? '<img src="' + esc(person.avatar_url) + '" alt="" loading="lazy" style="width:48px;height:48px;border-radius:50%;object-fit:cover">'
        : '<span style="width:48px;height:48px;border-radius:50%;display:grid;place-items:center;background:#dbeafe;color:#1557b0;font-weight:800">' + esc((person.display_name || 'FH').trim().split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase()) + '</span>';
      return '<article style="background:white;border-radius:12px;padding:11px;margin:0 0 8px;display:flex;align-items:center;gap:10px">' +
        '<button data-profile="' + esc(person.id) + '" style="border:0;background:none;padding:0">' + avatar + '</button>' +
        '<div style="min-width:0;flex:1"><div style="font-weight:800;font-size:13px">' + name + '</div>' +
        '<div style="font-size:11px;color:#65676b">' + username + '</div>' +
        '<div style="font-size:11px;color:#65676b">' + Number(person.mutual_count || 0) + ' mutual friends</div></div>' +
        action + '</article>';
    }).join('') + (hasMore ? '<button data-load-more style="width:100%;border:0;border-radius:9px;padding:12px;background:white;color:#0866ff;font-weight:800">' + (loadingMore ? 'Loading…' : 'Load more people') + '</button>' : '');
    panel.querySelectorAll('[data-profile]').forEach(button => button.addEventListener('click', () => window.fhFriendsProfile(button.dataset.profile)));
    panel.querySelectorAll('[data-accept]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true; button.textContent = 'Accepting…';
      try {
        await window.FaceHUB.api.respondFriendRequest(button.dataset.accept, 'confirm');
        search(query);
      } catch (error) {
        button.disabled = false; button.textContent = 'Accept';
        showMessage(error && error.message ? error.message : 'Could not accept request.');
      }
    }));
    panel.querySelectorAll('[data-add]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true; button.textContent = 'Sending…';
      try {
        await window.FaceHUB.api.sendFriendRequest(button.dataset.add);
        search(query);
      } catch (error) {
        button.disabled = false; button.textContent = 'Add Friend';
        const msg = error && error.message ? error.message : 'Could not send friend request.';
        if (typeof window.fhFriendsToast === 'function') window.fhFriendsToast(msg);
        else showMessage(msg);
      }
    }));
    const more = panel.querySelector('[data-load-more]');
    if (more) more.addEventListener('click', () => loadMore(query));
  }
  async function loadMore(query) {
    if (loadingMore || !hasMore || currentQuery !== query) return;
    loadingMore = true;
    const panel = host();
    const button = panel && panel.querySelector('[data-load-more]');
    if (button) { button.disabled = true; button.textContent = 'Loading…'; }
    try {
      const rows = await window.FaceHUB.api.searchProfiles(query, PAGE_SIZE, nextOffset);
      if (currentQuery !== query) return;
      loadingMore = false;
      renderResults(rows, query, true);
    } catch (error) {
      loadingMore = false;
      if (button) { button.disabled = false; button.textContent = 'Retry loading people'; }
      else showMessage(error && error.message ? error.message : 'Could not load more people.');
    }
  }
  function search(value) {
    currentQuery = String(value || '').trim();
    const query = currentQuery;
    const id = ++sequence;
    clearTimeout(debounce);
    results = []; nextOffset = 0; hasMore = false; loadingMore = false;
    if (query.length < 2) {
      const panel = document.getElementById('fhf-global-results');
      if (panel) panel.remove();
      return;
    }
    showMessage('Searching FaceHUB by full name or username…');
    debounce = setTimeout(async () => {
      try {
        const rows = await window.FaceHUB.api.searchProfiles(query, PAGE_SIZE, 0);
        if (id !== sequence) return;
        renderResults(rows, query, false);
      } catch (error) {
        if (id !== sequence) return;
        showMessage(error && error.message ? error.message : 'People search is temporarily unavailable.');
      }
    }, 280);
  }
  const original = window.fhFriendsSearch;
  if (typeof original === 'function') {
    window.fhFriendsSearch = value => {
      original(value);
      const input = document.getElementById('fhf-search');
      if (input) input.placeholder = 'Search full names or @usernames…';
      search(value);
    };
  }
  const priorRender = window.renderFriendsView;
  if (typeof priorRender === 'function') {
    window.renderFriendsView = () => {
      sequence++; currentQuery = ''; results = []; nextOffset = 0; hasMore = false;
      const panel = document.getElementById('fhf-global-results');
      if (panel) panel.remove();
      priorRender();
    };
  }
})();