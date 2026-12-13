'use strict';
const { fields, blank, totals, csvCell } = CourtStats;
const $ = (selector) => document.querySelector(selector);
let state = { roster: [], teams: [], games: [], active: null },
    selected = null,
    view = 'track',
    editing = null,
    editingTeam = null,
    storageBlocked = true,
    revision = 0;
let saveQueue = Promise.resolve();
let page = 'games',
    statisticsPlayer = null;
let editingPlayer = null,
    deletingPlayer = null,
    deletingTeam = null;
let pendingImport = null,
    pendingRosterImport = null;
let editingGame = null,
    deletingGame = null;
const esc = (value) =>
    String(value).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
const id = () => crypto.randomUUID();
const game = () => state.games.find((g) => g.id === state.active);
const clone = (value) => JSON.parse(JSON.stringify(value));
function notice(message) {
    $('#notice').textContent = message;
    const dialogs = document.querySelectorAll('dialog[open] .dialog-notice');
    if (dialogs.length) dialogs[dialogs.length - 1].textContent = message;
}
function validStats(s) {
    return (
        s &&
        fields.every(([key]) => Number.isSafeInteger(s[key]) && s[key] >= 0 && s[key] <= 1000000)
    );
}
// Existing IndexedDB games and undo snapshots predate BLK/TOV; add only missing counters.
function prepareSavedStats(data) {
    let updated = false;
    const prepare = (stats) => {
        if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return;
        for (const key of ['blocks', 'turnovers']) {
            if (!Object.prototype.hasOwnProperty.call(stats, key)) {
                stats[key] = 0;
                updated = true;
            }
        }
    };
    if (Array.isArray(data?.games))
        data.games.forEach((g) => {
            if (Array.isArray(g?.players)) g.players.forEach((p) => prepare(p?.stats));
            if (Array.isArray(g?.history)) g.history.forEach((h) => prepare(h?.before));
        });
    return updated;
}
function uniqueIds(records) {
    if (!Array.isArray(records)) return false;
    const seen = new Set();
    for (const record of records) {
        if (!record || typeof record.id !== 'string' || !record.id || seen.has(record.id))
            return false;
        seen.add(record.id);
    }
    return true;
}
function validPlayer(player) {
    return (
        player &&
        typeof player.name === 'string' &&
        player.name.trim().length > 0 &&
        player.name.length <= 60 &&
        typeof player.number === 'string' &&
        /^(?:[0-9]{1,3})?$/.test(player.number)
    );
}
function validState(data) {
    if (!data || !uniqueIds(data.roster) || !uniqueIds(data.teams) || !uniqueIds(data.games))
        return false;
    if (!data.roster.every(validPlayer)) return false;
    for (const team of data.teams) {
        if (
            typeof team.name !== 'string' ||
            !team.name.trim() ||
            team.name.length > 80 ||
            !Array.isArray(team.playerIds)
        )
            return false;
        if (new Set(team.playerIds).size !== team.playerIds.length) return false;
        if (!team.playerIds.every((id) => data.roster.some((player) => player.id === id)))
            return false;
    }
    for (const game of data.games) {
        if (typeof game.title !== 'string' || !game.title.trim() || game.title.length > 80)
            return false;
        if (typeof game.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(game.date)) return false;
        const date = new Date(game.date + 'T12:00:00Z');
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== game.date)
            return false;
        if (
            !uniqueIds(game.players) ||
            !game.players.every((player) => validPlayer(player) && validStats(player.stats))
        )
            return false;
        if (game.teamId != null && typeof game.teamId !== 'string') return false;
        if (game.teamName !== undefined && typeof game.teamName !== 'string') return false;
        if (!Array.isArray(game.history)) return false;
        for (const action of game.history) {
            if (
                !action ||
                !game.players.some((player) => player.id === action.playerId) ||
                !validStats(action.before) ||
                typeof action.label !== 'string'
            )
                return false;
        }
    }
    return data.active === null || data.games.some((game) => game.id === data.active);
}

function commit(change) {
    // Serialize rapid taps and save a complete draft only after its transaction commits.
    const pending = saveQueue.then(async () => {
        if (storageBlocked) {
            notice('Storage is unavailable. Reload before recording more plays.');
            return false;
        }
        const draft = clone(state);
        try {
            change(draft);
            const nextRevision = await CourtStorage.save(draft, revision);
            state = draft;
            revision = nextRevision;
            render();
            return true;
        } catch (error) {
            if (error.message.includes('another tab')) storageBlocked = true;
            notice(
                error.message.includes('another tab')
                    ? error.message
                    : 'Could not save. The change was not recorded. Check available browser storage and try again.'
            );
            return false;
        }
    });
    saveQueue = pending.then(() => undefined);
    return pending;
}
const dateText = (value) =>
    new Date(value + 'T12:00:00').toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
const playerLabel = (p) => `${p.number ? '#' + p.number + ' · ' : ''}${p.name}`;
function teamStats(g) {
    return g.players.reduce((all, p) => {
        fields.forEach(([k]) => (all[k] += p.stats[k]));
        return all;
    }, blank());
}
const teamColumns = [
    ['points', 'PTS', 'Points'],
    ['rebounds', 'REB', 'Total rebounds'],
    ['assists', 'AST', 'Assists'],
    ['steals', 'STL', 'Steals'],
    ['blocks', 'BLK', 'Blocks'],
    ['fgPct', 'FG%', 'Field goal percentage'],
    ['threePct', '3P%', 'Three-point percentage'],
    ['ftPct', 'FT%', 'Free throw percentage'],
    ['turnovers', 'TOV', 'Turnovers']
];
function render() {
    $('#game-count').textContent = state.games.length;
    $('#games').innerHTML = state.games.length
        ? state.games
              .map(
                  (g) =>
                      `<button class="game-item ${g.id === state.active ? 'active' : ''}" data-game="${esc(g.id)}"><span>${esc(g.title)}</span><small>${esc(dateText(g.date))} · ${g.players.length} Players</small></button>`
              )
              .join('')
        : '<p class="empty-small">Your games will appear here.</p>';
    if (page === 'statistics') {
        renderPlayerStatistics();
        return;
    }
    const g = game();
    if (!g) {
        $('#game-area').innerHTML =
            '<div class="empty"><div class="court-icon">◉</div><p class="eyebrow">READY WHEN YOU ARE</p><h2>Start At The Sidelines.</h2><p>Create a game and choose your players<br>to start tracking every play.</p><button class="primary" data-new>＋ Create Your First Game</button></div>';
        return;
    }
    if (!g.players.some((p) => p.id === selected)) selected = null;
    const t = totals(teamStats(g));
    $('#game-area').innerHTML =
        `<div class="game-heading"><div><p class="eyebrow">${esc(dateText(g.date))}</p><h2>${esc(g.title)}</h2>${g.teamName ? `<p class="game-team-label">${esc(g.teamName)}</p>` : ''}</div><div class="game-actions"><button data-game-details>Edit Game</button><button class="danger" data-game-delete>Delete Game</button><button data-export>↓ Export CSV</button></div></div>
  <div class="scoreboard" aria-label="Team Statistics">${teamColumns.map(([key, label, title], i) => `<div${i === 0 ? ' class="score-main"' : ''}><span title="${title}">${label}</span><strong>${t[key]}</strong></div>`).join('')}</div>
  <div class="toolbar"><div class="tabs" role="group" aria-label="Game View"><button data-view="track" aria-pressed="${view === 'track'}" class="${view === 'track' ? 'chosen' : ''}">◉ Track Plays</button><button data-view="table" aria-pressed="${view === 'table'}" class="${view === 'table' ? 'chosen' : ''}">▤ Box Score</button></div><button data-undo ${g.history.length ? '' : 'disabled'}>↶ Undo Last Action</button></div>
  ${view === 'track' ? trackMarkup(g) : tableMarkup(g)}
  <div class="activity"><span class="dot"></span><span>${g.history.length ? esc(g.history[g.history.length - 1].label) : 'Ready to record. Select a player to begin.'}</span><small>Saved locally</small></div>`;
}
function trackMarkup(g) {
    const p = g.players.find((p) => p.id === selected);
    return `<div class="section-heading"><h3>On The Roster <span class="muted">/ ${g.players.length}</span></h3><button data-add>＋ Add Players</button></div><div class="players">${g.players
        .map(
            (p) =>
                `<button class="player ${p.id === selected ? 'selected' : ''}" data-player="${esc(p.id)}" aria-pressed="${p.id === selected}"><span class="jersey">${esc(
                    p.number ||
                        p.name
                            .split(/\s+/)
                            .map((n) => n[0])
                            .join('')
                            .slice(0, 2)
                            .toUpperCase()
                )}</span><span class="player-name">${esc(p.name)}</span><span class="player-points">${totals(p.stats).points} <small>PTS</small></span></button>`
        )
        .join('')}</div>
  ${p ? `<div class="stat-panel"><div class="section-heading"><div><p class="eyebrow">RECORD A PLAY</p><h3>${esc(playerLabel(p))}</h3></div><button data-edit="${esc(p.id)}">Edit Totals</button></div><div class="stat-grid">${fields.map(([key, label, symbol, type]) => `<button class="stat ${type}" data-stat="${key}" aria-label="Record ${esc(label)} for ${esc(p.name)}"><span class="stat-icon">${symbol}${type === 'made' ? '<sup>✓</sup>' : type === 'missed' ? '<sup>×</sup>' : ''}</span><span>${label}</span><b>${p.stats[key]}</b></button>`).join('')}</div><p class="small muted">One tap = one play. Made shots update points and attempts automatically.</p></div>` : `<div class="select-hint"><span>↑</span><h3>${g.players.length ? 'Who Made The Play?' : 'Build Your Game Roster'}</h3><p>${g.players.length ? 'Select a player above to reveal their stat buttons.' : 'Add saved players to start recording.'}</p></div>`}`;
}
const columns = [
    ['points', 'PTS'],
    ['rebounds', 'REB'],
    ['assists', 'AST'],
    ['steals', 'STL'],
    ['blocks', 'BLK'],
    ['fgm', 'FGM'],
    ['fga', 'FGA'],
    ['fgPct', 'FG%'],
    ['threeMade', '3PM'],
    ['threeAtt', '3PA'],
    ['threePct', '3P%'],
    ['ftMade', 'FTM'],
    ['ftAtt', 'FTA'],
    ['ftPct', 'FT%'],
    ['offReb', 'OREB'],
    ['defReb', 'DREB'],
    ['turnovers', 'TOV']
];
function tableMarkup(g) {
    const row = (name, stats, action = '') =>
        `<tr><th scope="row">${name}</th>${columns.map(([key]) => `<td>${totals(stats)[key]}</td>`).join('')}<td>${action}</td></tr>`;
    return `<div class="section-heading"><h3>Game Box Score</h3><button data-add>＋ Add Players</button></div><div class="table-wrap"><table><caption class="sr-only">Player And Team Basketball Statistics</caption><thead><tr><th scope="col">Player</th>${columns.map(([, label]) => `<th scope="col">${label}</th>`).join('')}<th scope="col">Edit</th></tr></thead><tbody>${g.players.map((p) => row(esc(playerLabel(p)), p.stats, `<button data-edit="${esc(p.id)}" aria-label="Edit Stats For ${esc(p.name)}">Edit</button>`)).join('')}</tbody><tfoot>${row('Team Total', teamStats(g))}</tfoot></table></div>`;
}
function renderPlayerStatistics() {
    const players = CourtPlayerStatistics.listPlayers(state);
    if (!players.some((player) => player.id === statisticsPlayer))
        statisticsPlayer = players[0]?.id || null;
    const player = players.find((player) => player.id === statisticsPlayer);
    const report = CourtPlayerStatistics.getReport(state, statisticsPlayer);
    const tableHead = columns.map(([, label]) => `<th scope="col">${label}</th>`).join('');
    const cells = (values) => columns.map(([key]) => `<td>${esc(values[key])}</td>`).join('');
    const averageRow = (name, summary) =>
        `<tr><th scope="row">${esc(name)}</th><td>${summary.gamesPlayed}</td>${cells(summary.averages)}</tr>`;
    const highlights = [
        ['GP', report.overall.gamesPlayed],
        ['PTS / Game', report.overall.averages.points],
        ['REB / Game', report.overall.averages.rebounds],
        ['AST / Game', report.overall.averages.assists],
        ['FG%', report.overall.averages.fgPct],
        ['3P%', report.overall.averages.threePct]
    ];
    $('#game-area').innerHTML = `
    <div class="game-heading"><h2>Player Statistics</h2><div class="game-actions">${player ? '<button data-export-player>↓ Export Player CSV</button>' : ''}<button data-back-game>Back To Games</button></div></div>
    ${
        players.length
            ? `
      <div class="statistics-picker"><span class="jersey" aria-hidden="true">${esc(player.number || '♟')}</span>
        <label>Select Player<select id="statistics-player" aria-label="Select Player">${players.map((item) => `<option value="${esc(item.id)}" ${item.id === statisticsPlayer ? 'selected' : ''}>${esc(playerLabel(item))}${item.historyOnly ? ' (History Only)' : ''}</option>`).join('')}</select></label>
        <span class="small muted">${report.overall.gamesPlayed} Games Played</span>
      </div>
      <h3>Overall Averages</h3>
      <div class="scoreboard statistics-summary">${highlights.map(([label, value], i) => `<div${i === 0 ? ' class="score-main"' : ''}><span>${label}</span><strong>${esc(value)}</strong></div>`).join('')}</div>
      <div class="section-heading"><h3>Team Averages</h3><span class="small muted">Per Game</span></div>
      <div class="table-wrap"><table><caption class="sr-only">Team And Overall Per-Game Averages</caption><thead><tr><th scope="col">Team</th><th scope="col">GP</th>${tableHead}</tr></thead>
        <tbody>${report.teams.map((team) => averageRow(team.name, team.summary)).join('')}</tbody><tfoot>${averageRow('Overall Average', report.overall)}</tfoot></table></div>
      <div class="section-heading statistics-heading"><h3>Game History</h3><span class="small muted">${report.appearances.length} Games</span></div>
      ${report.appearances.length ? `<div class="table-wrap"><table><caption class="sr-only">Player Game-By-Game Box Scores</caption><thead><tr><th scope="col">Game / Date</th><th scope="col">Team</th>${tableHead}</tr></thead><tbody>${report.appearances.map(({ game, player }) => `<tr><th scope="row">${esc(game.title)}<span class="statistics-date">${esc(dateText(game.date))}</span></th><td>${esc(game.teamName || 'No Team')}</td>${cells(totals(player.stats))}</tr>`).join('')}</tbody></table></div>` : '<p class="muted small">This player has no game roster appearances yet.</p>'}
      <p class="small muted">Games Played includes every roster appearance, even with zero statistics. Shooting percentages use combined makes and attempts.</p>
    `
            : '<p class="muted">Add players or create a game to start viewing player statistics.</p>'
    }`;
}
$('#statistics-button').onclick = () => {
    if (storageBlocked) return;
    page = 'statistics';
    render();
};
document.addEventListener('change', (event) => {
    if (event.target.id === 'statistics-player') {
        statisticsPlayer = event.target.value;
        render();
        $('#statistics-player').focus();
    }
});
function teamOptions() {
    return (
        '<option value="">Individual Players / No Team</option>' +
        state.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')
    );
}
function resetPlayerForm(player = null) {
    editingPlayer = player?.id || null;
    const form = $('#player-form');
    form.reset();
    $('#player-form-title').textContent = player ? 'Edit Player' : 'Add A Player';
    form.elements.name.value = player?.name || '';
    form.elements.number.value = player?.number || '';
    $('#player-teams').innerHTML =
        state.teams
            .map((team) => {
                const assigned = player && team.playerIds.includes(player.id);
                return `<label class="check-row"><input type="checkbox" name="teams" value="${esc(team.id)}" ${assigned ? 'checked' : ''}>${esc(team.name)}</label>`;
            })
            .join('') ||
        '<p class="small muted">No saved teams yet. This player can be saved without a team.</p>';
    form.querySelector('[type="submit"]').textContent = player
        ? 'Save Player Changes'
        : '＋ Save Player';
    $('#player-cancel').hidden = !player;
}
function showRoster() {
    resetPlayerForm();
    $('#roster-dialog .dialog-notice').textContent = '';
    renderRoster();
    $('#roster-dialog').showModal();
}
function renderRoster() {
    $('#roster-list').innerHTML = state.roster.length
        ? state.roster
              .map(
                  (p) =>
                      `<div class="roster-row"><span class="jersey">${esc(p.number || '♟')}</span><div class="roster-details"><strong>${esc(p.name)}</strong><p class="small muted">${esc(
                          state.teams
                              .filter((t) => t.playerIds.includes(p.id))
                              .map((t) => t.name)
                              .join(' · ') || 'Individual player'
                      )}</p></div><div class="player-actions"><button data-player-edit="${esc(p.id)}" aria-label="Edit Player ${esc(p.name)}">Edit</button><button class="danger" data-player-delete="${esc(p.id)}" aria-label="Delete Player ${esc(p.name)}">Delete</button></div></div>`
              )
              .join('')
        : '<p class="muted">No players yet. Add your first player above.</p>';
}

function choices(players, checked = false) {
    return (
        players
            .map(
                (p) =>
                    `<label class="check-row"><input type="checkbox" name="players" value="${esc(p.id)}" ${checked ? 'checked' : ''}>${esc(playerLabel(p))}</label>`
            )
            .join('') ||
        '<p class="muted">No available players. Add players in Manage Player Roster.</p>'
    );
}
function selectTeamPlayers(container, teamId) {
    const ids = state.teams.find((t) => t.id === teamId)?.playerIds || [];
    container
        .querySelectorAll('input[name="players"]')
        .forEach((input) => (input.checked = ids.includes(input.value)));
}
function showGameDialog() {
    $('#game-form').reset();
    const d = new Date();
    $('#game-form').elements.date.value =
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    $('#game-team').innerHTML = teamOptions();
    $('#game-player-options').innerHTML = choices(state.roster, true);
    $('#game-dialog').showModal();
}
function renderTeams() {
    $('#teams-list').innerHTML =
        state.teams
            .map(
                (t) =>
                    `<div class="team-row"><div><strong>${esc(t.name)}</strong><small>${t.playerIds.length} players</small></div><div class="team-actions"><button data-team-edit="${esc(t.id)}" aria-label="Edit Team ${esc(t.name)}">Edit</button><button class="danger" data-team-delete="${esc(t.id)}" aria-label="Delete Team ${esc(t.name)}">Delete</button></div></div>`
            )
            .join('') || '<p class="muted">No teams yet. Create your first team below.</p>';
}
function resetTeamForm(team = null) {
    editingTeam = team?.id || null;
    $('#team-form').reset();
    $('#team-form-title').textContent = team ? 'Edit Team' : 'Create A Team';
    $('#team-form').elements.name.value = team?.name || '';
    $('#team-player-options').innerHTML = choices(state.roster);
    if (team) selectTeamPlayers($('#team-player-options'), team.id);
}
$('#new-game').onclick = showGameDialog;
$('#roster-button').onclick = showRoster;
$('#teams-button').onclick = () => {
    renderTeams();
    resetTeamForm();
    $('#teams-dialog').showModal();
};
$('#team-new').onclick = () => resetTeamForm();
$('#player-cancel').onclick = () => resetPlayerForm();
$('#game-team').onchange = (e) => selectTeamPlayers($('#game-player-options'), e.target.value);
$('#add-team').onchange = (e) => selectTeamPlayers($('#add-options'), e.target.value);
document
    .querySelectorAll('[data-close]')
    .forEach((b) => (b.onclick = () => b.closest('dialog').close()));
// Prevent accidental duplicate form submissions while an asynchronous save is pending.
function onSaveForm(selector, handler) {
    $(selector).onsubmit = async (e) => {
        e.preventDefault();
        const button = e.target.querySelector('[type="submit"]');
        if (button.disabled || storageBlocked) return;
        button.disabled = true;
        try {
            await handler(e.target);
        } finally {
            button.disabled = false;
        }
    };
}
onSaveForm('#game-details-form', async (form) => {
    const gameId = editingGame;
    const title = form.elements.title.value.trim();
    const date = form.elements.date.value;
    if (!title) return form.elements.title.focus();
    if (await commit((data) => CourtGames.updateGame(data, gameId, title, date))) {
        $('#game-details-dialog').close();
        notice('Game name and date updated.');
    }
});
onSaveForm('#delete-game-form', async () => {
    const gameId = deletingGame;
    if (!gameId) return;
    if (await commit((data) => CourtGames.deleteGame(data, gameId))) {
        deletingGame = null;
        selected = null;
        $('#delete-game-dialog').close();
        render();
        notice('Game deleted. Saved teams and players were kept.');
    }
});
onSaveForm('#roster-import-form', async () => {
    const pending = pendingRosterImport;
    if (!pending) return;
    let result;
    const saved = await commit((data) => {
        if (pending.type === 'json') CourtRoster.replaceRoster(data, pending.data);
        else result = CourtRoster.appendCsv(data, pending.rows, id);
    });
    if (!saved) return;
    pendingRosterImport = null;
    editingPlayer = null;
    editingTeam = null;
    $('#roster-import-dialog').close();
    $('#data-dialog').close();
    notice(
        pending.type === 'json'
            ? 'Saved teams and players replaced. Existing games were kept.'
            : `CSV imported: ${result.teamsAdded} teams, ${result.playersAdded} players, and ${result.membershipsAdded} memberships added.`
    );
});
$('#roster-import-dialog').addEventListener('close', () => {
    pendingRosterImport = null;
});
onSaveForm('#team-form', async (f) => {
    const name = f.elements.name.value.trim();
    if (!name) return f.elements.name.focus();
    const playerIds = new FormData(f).getAll('players'),
        teamId = editingTeam || id();
    if (
        await commit((s) => {
            const team = s.teams.find((t) => t.id === teamId);
            if (team) {
                team.name = name;
                team.playerIds = playerIds;
            } else s.teams.push({ id: teamId, name, playerIds });
        })
    ) {
        renderTeams();
        resetTeamForm();
        notice('Team saved. Existing game rosters are preserved.');
    }
});
onSaveForm('#player-form', async (f) => {
    const name = f.elements.name.value.trim();
    if (!name) return f.elements.name.focus();
    const number = f.elements.number.value.trim(),
        playerId = editingPlayer;
    const teamIds = new FormData(f).getAll('teams');
    if (playerId) {
        if (await commit((s) => CourtPlayers.updatePlayer(s, playerId, name, number, teamIds))) {
            resetPlayerForm();
            renderRoster();
            notice('Player information updated. Existing games are preserved.');
        }
        return;
    }
    const player = { id: id(), name, number };
    if (
        await commit((s) => {
            s.roster.push(player);
            CourtPlayers.assignTeams(s, player.id, teamIds);
        })
    ) {
        resetPlayerForm();
        renderRoster();
        notice('Player saved to reusable roster.');
    }
});
onSaveForm('#delete-player-form', async () => {
    const playerId = deletingPlayer;
    if (!playerId) return;
    if (await commit((s) => CourtPlayers.deletePlayer(s, playerId))) {
        deletingPlayer = null;
        $('#delete-player-dialog').close();
        if (editingPlayer === playerId) resetPlayerForm();
        renderRoster();
        notice('Player removed from the saved roster and teams. Existing games are preserved.');
    }
});
onSaveForm('#delete-team-form', async () => {
    const teamId = deletingTeam;
    if (!teamId) return;
    if (await commit((data) => CourtPlayers.deleteTeam(data, teamId))) {
        deletingTeam = null;
        $('#delete-team-dialog').close();
        if (editingTeam === teamId) resetTeamForm();
        renderTeams();
        notice('Saved team deleted. Players and existing games were kept.');
    }
});
onSaveForm('#import-form', async () => {
    const replacement = pendingImport;
    if (!replacement) return;
    if (await commit((data) => CourtData.replaceData(data, replacement))) {
        pendingImport = null;
        selected = null;
        editingPlayer = null;
        editingTeam = null;
        view = 'track';
        $('#import-dialog').close();
        $('#data-dialog').close();
        render();
        notice('All app data replaced successfully.');
    }
});
$('#import-dialog').addEventListener('close', () => {
    pendingImport = null;
});
onSaveForm('#game-form', async (f) => {
    const title = f.elements.title.value.trim();
    if (!title) return f.elements.title.focus();
    const ids = new FormData(f).getAll('players'),
        newId = id(),
        date = f.elements.date.value,
        teamId = f.elements.team.value;
    if (
        await commit((s) => {
            s.games.unshift({
                id: newId,
                title,
                date,
                teamId: teamId || null,
                teamName: s.teams.find((t) => t.id === teamId)?.name || '',
                players: s.roster
                    .filter((p) => ids.includes(p.id))
                    .map((p) => ({ ...p, stats: blank() })),
                history: []
            });
            s.active = newId;
        })
    ) {
        selected = null;
        view = 'track';
        page = 'games';
        render();
        $('#game-dialog').close();
        notice('Game created.');
    }
});
onSaveForm('#add-form', async (f) => {
    const ids = new FormData(f).getAll('players'),
        gameId = game().id;
    if (
        await commit((s) => {
            const g = s.games.find((g) => g.id === gameId);
            s.roster
                .filter((p) => ids.includes(p.id) && !g.players.some((x) => x.id === p.id))
                .forEach((p) => g.players.push({ ...p, stats: blank() }));
        })
    )
        $('#add-dialog').close();
});
onSaveForm('#edit-form', async (f) => {
    const updated = Object.fromEntries(fields.map(([key]) => [key, Number(f.elements[key].value)]));
    if (!validStats(updated)) return;
    const gameId = game().id,
        playerId = editing;
    if (
        await commit((s) => {
            const g = s.games.find((g) => g.id === gameId),
                p = g.players.find((p) => p.id === playerId);
            g.history.push({
                playerId: p.id,
                before: clone(p.stats),
                label: `Corrected statistics · ${p.name}`
            });
            g.history = g.history.slice(-200);
            p.stats = updated;
        })
    ) {
        $('#edit-dialog').close();
        notice('Corrections saved. Undo can restore the previous totals.');
    }
});
document.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || storageBlocked) return;
    if (b.hasAttribute('data-back-game')) {
        page = 'games';
        render();
    }
    if (b.hasAttribute('data-new')) showGameDialog();
    if (b.hasAttribute('data-game-details')) {
        const current = game();
        editingGame = current.id;
        $('#game-details-form').elements.title.value = current.title;
        $('#game-details-form').elements.date.value = current.date;
        $('#game-details-dialog .dialog-notice').textContent = '';
        $('#game-details-dialog').showModal();
    }
    if (b.hasAttribute('data-game-delete')) {
        const current = game();
        deletingGame = current.id;
        $('#delete-game-description').textContent =
            `Delete ${current.title} (${dateText(current.date)})?`;
        $('#delete-game-dialog .dialog-notice').textContent = '';
        $('#delete-game-dialog').showModal();
    }
    if (b.dataset.playerEdit) {
        resetPlayerForm(state.roster.find((p) => p.id === b.dataset.playerEdit));
        $('#player-form').elements.name.focus();
    }
    if (b.dataset.playerDelete) {
        const player = state.roster.find((p) => p.id === b.dataset.playerDelete);
        if (!player) return;
        deletingPlayer = player.id;
        $('#delete-player-description').textContent = `Delete ${playerLabel(player)}?`;
        $('#delete-player-dialog .dialog-notice').textContent = '';
        $('#delete-player-dialog').showModal();
    }
    if (b.dataset.teamDelete) {
        const team = state.teams.find((team) => team.id === b.dataset.teamDelete);
        if (!team) return;
        deletingTeam = team.id;
        $('#delete-team-description').textContent = `Delete ${team.name}?`;
        $('#delete-team-dialog .dialog-notice').textContent = '';
        $('#delete-team-dialog').showModal();
    }
    if (b.dataset.teamEdit) {
        resetTeamForm(state.teams.find((t) => t.id === b.dataset.teamEdit));
    }
    if (b.dataset.game) {
        page = 'games';
        const gameId = b.dataset.game;
        if (await commit((s) => (s.active = gameId))) {
            selected = null;
            render();
        }
    }
    if (b.dataset.view) {
        view = b.dataset.view;
        render();
    }
    if (b.dataset.player) {
        selected = b.dataset.player;
        render();
    }
    if (b.hasAttribute('data-add')) {
        $('#add-team').innerHTML = teamOptions();
        $('#add-options').innerHTML = choices(
            state.roster.filter((p) => !game().players.some((x) => x.id === p.id))
        );
        $('#add-dialog').showModal();
    }
    if (b.dataset.stat) {
        const key = b.dataset.stat,
            label = fields.find((f) => f[0] === key)?.[1],
            gameId = game().id,
            playerId = selected;
        if (!label) return;
        if (
            await commit((s) => {
                const g = s.games.find((g) => g.id === gameId),
                    p = g.players.find((p) => p.id === playerId);
                if (p.stats[key] >= 1000000) throw Error();
                g.history.push({
                    playerId: p.id,
                    before: clone(p.stats),
                    label: `${label} · ${p.name}`
                });
                g.history = g.history.slice(-200);
                p.stats[key]++;
            })
        )
            notice(`${label} recorded.`);
    }
    if (b.hasAttribute('data-undo')) {
        const gameId = game().id;
        if (
            await commit((s) => {
                const g = s.games.find((g) => g.id === gameId);
                if (!g.history.length) return;
                const last = g.history.pop();
                g.players.find((p) => p.id === last.playerId).stats = last.before;
            })
        )
            notice('Last action undone.');
    }
    if (b.dataset.edit) {
        const p = game().players.find((p) => p.id === b.dataset.edit);
        editing = p.id;
        $('#edit-title').textContent = `Edit ${p.name}`;
        $('#edit-fields').innerHTML = fields
            .map(
                ([key, label]) =>
                    `<label>${label}<input type="number" name="${key}" min="0" max="1000000" step="1" required value="${p.stats[key]}"></label>`
            )
            .join('');
        $('#edit-dialog').showModal();
    }
    if (b.hasAttribute('data-export-player')) {
        const playerId = statisticsPlayer;
        await saveQueue;
        const player = CourtPlayerStatistics.listPlayers(state).find(
            (player) => player.id === playerId
        );
        if (!player) return;
        const content = CourtPlayerStatistics.exportCsv(state, playerId, columns);
        const filename = player.name.replace(/[^a-z0-9_-]/gi, '-') || 'player';
        downloadFile(`${filename}-statistics.csv`, content, 'text/csv;charset=utf-8;');
        notice('Player statistics CSV exported.');
    }
    if (b.hasAttribute('data-export')) {
        await saveQueue;
        exportCsv();
    }
});
function exportCsv() {
    const g = game();
    const headings = [
        'Game',
        'Date',
        'Team',
        'Player',
        'Number',
        ...columns.map(([, label]) => label)
    ];
    const record = (name, number, s) => [
        g.title,
        g.date,
        g.teamName || '',
        name,
        number,
        ...columns.map(([key]) => totals(s)[key])
    ];
    const rows = [
        headings,
        ...g.players.map((p) => record(p.name, p.number, p.stats)),
        record('Team Total', '', teamStats(g))
    ];
    const content = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    downloadFile(
        `${g.date}-${g.title.replace(/[^a-z0-9_-]/gi, '-')}.csv`,
        content,
        'text/csv;charset=utf-8;'
    );
    notice('CSV exported.');
}
function downloadFile(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function showDataDialog() {
    if (storageBlocked) return;
    $('#import-data').value = '';
    $('#import-roster').value = '';
    $('#data-dialog .dialog-notice').textContent = '';
    $('#data-dialog').showModal();
}
async function exportAllData() {
    await saveQueue;
    downloadFile('courtside-data.json', CourtData.exportBackup(state), 'application/json');
    notice('All app data exported. Share the JSON file to transfer it to another device.');
}
async function previewImport() {
    const file = $('#import-data').files[0];
    $('#import-data').value = '';
    pendingImport = null;
    if (!file) return;
    $('#import-data').disabled = true;
    try {
        if (file.size > 20 * 1024 * 1024) throw new Error('Choose a file smaller than 20 MB.');
        const data = CourtData.readBackup(await file.text(), validState, prepareSavedStats);
        if (!$('#data-dialog').open) return;
        pendingImport = data;
        $('#import-description').textContent =
            `The selected file contains ${data.roster.length} players, ${data.teams.length} teams, and ${data.games.length} games.`;
        $('#import-dialog .dialog-notice').textContent = '';
        $('#import-dialog').showModal();
    } catch (error) {
        notice(`Import canceled: ${error.message}`);
    } finally {
        $('#import-data').disabled = false;
    }
}
async function exportRoster(type) {
    await saveQueue;
    if (type === 'json')
        downloadFile('courtside-roster.json', CourtRoster.exportJson(state), 'application/json');
    else
        downloadFile(
            'courtside-roster.csv',
            CourtRoster.exportCsv(state),
            'text/csv;charset=utf-8;'
        );
    notice('Teams and players exported.');
}
async function previewRosterImport() {
    const input = $('#import-roster');
    const file = input.files[0];
    input.value = '';
    pendingRosterImport = null;
    if (!file) return;
    input.disabled = true;
    try {
        if (file.size > 20 * 1024 * 1024) throw new Error('Choose a file smaller than 20 MB.');
        const text = await file.text();
        let pending;
        if (file.name.toLowerCase().endsWith('.csv')) {
            const rows = CourtRoster.readCsv(text);
            pending = { type: 'csv', rows };
            $('#roster-import-title').textContent = 'Append Teams And Players?';
            $('#roster-import-description').textContent =
                `${rows.length} CSV records are ready to import.`;
            $('#roster-import-effect').textContent =
                'Existing teams and players will be kept. Matching teams and players will be reused; new records and memberships will be added. Existing games stay unchanged.';
            $('#confirm-roster-import').textContent = 'Append Teams And Players';
            $('#confirm-roster-import').className = 'primary';
        } else {
            const data = CourtRoster.readJson(text, validState);
            pending = { type: 'json', data };
            $('#roster-import-title').textContent = 'Replace Teams And Players?';
            $('#roster-import-description').textContent =
                `The file contains ${data.roster.length} players and ${data.teams.length} teams.`;
            $('#roster-import-effect').textContent =
                'This replaces every saved team and reusable player, preserving the imported IDs. Existing games and their player snapshots, statistics, and undo history are kept. Export your current roster first if you want to keep a copy. Replacement cannot be undone through the app.';
            $('#confirm-roster-import').textContent = 'Replace Teams And Players';
            $('#confirm-roster-import').className = 'danger';
        }
        if (!$('#data-dialog').open) return;
        pendingRosterImport = pending;
        $('#roster-import-dialog .dialog-notice').textContent = '';
        $('#roster-import-dialog').showModal();
    } catch (error) {
        notice(`Import canceled: ${error.message}`);
    } finally {
        input.disabled = false;
    }
}
$('#export-roster-json').onclick = () => exportRoster('json');
$('#export-roster-csv').onclick = () => exportRoster('csv');
$('#import-roster').onchange = previewRosterImport;
$('#data-button').onclick = showDataDialog;
$('#export-data').onclick = exportAllData;
$('#import-data').onchange = previewImport;

let installPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('#install').hidden = false;
});
$('#install').onclick = async () => {
    if (installPrompt) {
        await installPrompt.prompt();
        installPrompt = null;
        $('#install').hidden = true;
    }
};
function connectionStatus() {
    $('#offline-status').textContent = navigator.onLine
        ? 'On-device storage'
        : 'Offline · on-device storage';
}
window.addEventListener('online', connectionStatus);
window.addEventListener('offline', connectionStatus);
connectionStatus();
async function initialize() {
    $('#new-game').disabled = true;
    $('#roster-button').disabled = true;
    $('#teams-button').disabled = true;
    try {
        const loaded = await CourtStorage.load(validState, prepareSavedStats);
        state = loaded.data;
        revision = loaded.revision;
        storageBlocked = false;
        notice('Saved data loaded. Ready to record.');
        render();
        $('#new-game').disabled = false;
        $('#roster-button').disabled = false;
        $('#teams-button').disabled = false;
    } catch (error) {
        notice(
            `Storage unavailable. ${error.message} Recording is paused to protect existing data.`
        );
    }
}
// Reload once when an updated worker takes control, avoiding mixed old/new app files.
let reloading = false;
navigator.serviceWorker?.addEventListener('controllerchange', () => {
    if (navigator.serviceWorker.controller && !reloading) {
        reloading = true;
        saveQueue.finally(() => location.reload());
    }
});
if ('serviceWorker' in navigator && ['http:', 'https:'].includes(location.protocol)) {
    navigator.serviceWorker
        .register('./service-worker.js')
        .catch(() => notice('Offline setup failed. Reload while connected to try again.'));
}
render();
initialize();
