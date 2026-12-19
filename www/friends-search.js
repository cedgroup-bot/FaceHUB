(() => {
  'use strict';
  let sequence = 0;
  let debounce = null;
  let currentQuery = '';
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
  function renderResults(rows, query) {
    const panel = host();
    if (!panel || currentQuery !== query) return;
    if (!rows.length) { showMessage('No people found. Try another full name or username.'); return; }
    panel.innerHTML = '<div style="font-weight:800;font-size:15px;margin:0 0 9px">People on FaceHUB</div>' + rows.map(person => {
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
    }).join('');
    panel.querySelectorAll('[data-profile]').forEach(button => button.addEventListener('click', () => window.fhFriendsProfile(button.dataset.profile)));
    panel.querySelectorAll('[data-accept]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true; button.textContent = 'Accepting…';
      try {
        await window.FaceHUB.api.respondFriendRequest(button.dataset.accept, 'confirm');
        button.textContent = 'Friends';
        button.style.background = '#e4e6eb'; button.style.color = '#1c1e21';
        if (typeof window.fhFriendsRefresh === 'function') window.fhFriendsRefresh();
      } catch (error) {
        button.disabled = false; button.textContent = 'Accept';
        showMessage(error && error.message ? error.message : 'Could not accept request.');
      }
    }));
    panel.querySelectorAll('[data-add]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true; button.textContent = 'Sending…';
      try {
        await window.FaceHUB.api.sendFriendRequest(button.dataset.add);
        button.textContent = 'Request Sent';
        button.style.background = '#e4e6eb'; button.style.color = '#1c1e21';
        if (typeof window.fhFriendsRefresh === 'function') window.fhFriendsRefresh();
      } catch (error) {
        button.disabled = false; button.textContent = 'Add Friend';
        const msg = error && error.message ? error.message : 'Could not send friend request.';
        if (typeof window.fhFriendsToast === 'function') window.fhFriendsToast(msg);
        else showMessage(msg);
      }
    }));
  }
  function search(value) {
    currentQuery = String(value || '').trim();
    const query = currentQuery;
    const id = ++sequence;
    clearTimeout(debounce);
    if (query.length < 2) {
      const panel = document.getElementById('fhf-global-results');
      if (panel) panel.remove();
      return;
    }
    showMessage('Searching all FaceHUB members…');
    debounce = setTimeout(async () => {
      try {
        const rows = await window.FaceHUB.api.searchProfiles(query, 30);
        if (id !== sequence) return;
        renderResults(rows, query);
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
    window.renderFriendsView = () => { sequence++; currentQuery = ''; const panel = document.getElementById('fhf-global-results'); if (panel) panel.remove(); priorRender(); };
  }
})();