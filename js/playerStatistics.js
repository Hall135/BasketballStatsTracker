/* Derived reports use roster appearances and never modify saved records. */
(function (root) {
    function listPlayers(data) {
        const players = data.roster.map((player) => ({ ...player, historyOnly: false }));
        const games = [...data.games].sort((a, b) => b.date.localeCompare(a.date));
        for (const game of games) {
            for (const player of game.players) {
                if (!players.some((saved) => saved.id === player.id)) {
                    players.push({
                        id: player.id,
                        name: player.name,
                        number: player.number,
                        historyOnly: true
                    });
                }
            }
        }
        return players;
    }

    function summarize(appearances) {
        const raw = CourtStats.blank();
        for (const appearance of appearances) {
            for (const [key] of CourtStats.fields) raw[key] += appearance.player.stats[key];
        }
        const totals = CourtStats.totals(raw);
        const averages = {};
        for (const [key, value] of Object.entries(totals)) {
            averages[key] =
                typeof value === 'string'
                    ? value
                    : appearances.length
                      ? (value / appearances.length).toFixed(1)
                      : '—';
        }
        return { gamesPlayed: appearances.length, totals, averages };
    }

    function getReport(data, playerId) {
        const appearances = [];
        const teams = [];
        const games = [...data.games].sort((a, b) => b.date.localeCompare(a.date));
        for (const game of games) {
            const player = game.players.find((player) => player.id === playerId);
            if (!player) continue;
            const appearance = { game, player };
            appearances.push(appearance);
            const key = game.teamId
                ? 'id:' + game.teamId
                : game.teamName
                  ? 'name:' + game.teamName
                  : 'unassigned';
            let team = teams.find((team) => team.key === key);
            if (!team) {
                team = { key, name: game.teamName || 'No Team', appearances: [] };
                teams.push(team);
            }
            team.appearances.push(appearance);
        }
        // Include current memberships even when the player has not played for them yet.
        for (const saved of data.teams) {
            if (
                saved.playerIds.includes(playerId) &&
                !teams.some((team) => team.key === 'id:' + saved.id)
            ) {
                teams.push({ key: 'id:' + saved.id, name: saved.name, appearances: [] });
            }
        }
        return {
            appearances,
            overall: summarize(appearances),
            teams: teams.map((team) => ({ ...team, summary: summarize(team.appearances) }))
        };
    }

    function exportCsv(data, playerId, columns) {
        const player = listPlayers(data).find((player) => player.id === playerId);
        if (!player) throw new Error('Select a player to export.');
        const report = getReport(data, playerId);
        const rows = [
            [
                'Section',
                'Player',
                'Number',
                'Game',
                'Date',
                'Team',
                'GP',
                ...columns.map(([, label]) => label)
            ]
        ];
        for (const { game, player: snapshot } of report.appearances) {
            const values = CourtStats.totals(snapshot.stats);
            rows.push([
                'Game History',
                snapshot.name,
                snapshot.number,
                game.title,
                game.date,
                game.teamName || 'No Team',
                1,
                ...columns.map(([key]) => values[key])
            ]);
        }
        for (const team of report.teams) {
            rows.push([
                'Team Averages',
                player.name,
                player.number,
                '',
                '',
                team.name,
                team.summary.gamesPlayed,
                ...columns.map(([key]) => team.summary.averages[key])
            ]);
        }
        rows.push([
            'Overall Averages',
            player.name,
            player.number,
            '',
            '',
            '',
            report.overall.gamesPlayed,
            ...columns.map(([key]) => report.overall.averages[key])
        ]);
        return (
            '\uFEFF' +
            rows.map((row) => row.map(CourtStats.csvCell).join(',')).join('\r\n') +
            '\r\n'
        );
    }

    root.CourtPlayerStatistics = { listPlayers, summarize, getReport, exportCsv };
})(globalThis);
