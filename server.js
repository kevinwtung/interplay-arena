/**
 * Interplay Arena - WebSocket Game Server
 * Real-time multiplayer top-down shooter
 */

const WebSocket = require('ws');
const http = require('http');

const PORT = process.env.PORT || 8081;
const TICK_RATE = 60; // Server updates per second
const ARENA_WIDTH = 800;
const ARENA_HEIGHT = 600;

// Game state
const players = new Map();
const projectiles = [];
let projectileId = 0;

// Create HTTP server
const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Interplay Arena Game Server');
});

// Create WebSocket server
const wss = new WebSocket.Server({ server });

// Generate unique player ID
function generateId() {
    return Math.random().toString(36).substr(2, 9);
}

// Get random spawn position
function getSpawnPosition() {
    const margin = 50;
    return {
        x: margin + Math.random() * (ARENA_WIDTH - margin * 2),
        y: margin + Math.random() * (ARENA_HEIGHT - margin * 2)
    };
}

// Broadcast to all players
function broadcast(data, excludeId = null) {
    const message = JSON.stringify(data);
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN && client.playerId !== excludeId) {
            client.send(message);
        }
    });
}

// Send to specific player
function sendTo(ws, data) {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

// Handle new connection
wss.on('connection', (ws) => {
    const playerId = generateId();
    ws.playerId = playerId;
    
    console.log(`Player connected: ${playerId}`);
    
    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            handleMessage(ws, playerId, data);
        } catch (e) {
            console.error('Invalid message:', e);
        }
    });
    
    ws.on('close', () => {
        const player = players.get(playerId);
        if (player) {
            console.log(`Player disconnected: ${player.name} (${playerId})`);
            players.delete(playerId);
            broadcast({ type: 'playerLeft', playerId });
        }
    });
});

// Handle incoming messages
function handleMessage(ws, playerId, data) {
    switch (data.type) {
        case 'join':
            const spawn = getSpawnPosition();
            const newPlayer = {
                id: playerId,
                name: data.name.slice(0, 15), // Limit name length
                x: spawn.x,
                y: spawn.y,
                angle: 0,
                health: 10,
                maxHealth: 10,
                ammo: 3,
                maxAmmo: 3,
                kills: 0,
                deaths: 0,
                color: data.color || getRandomColor(),
                lastReload: Date.now()
            };
            players.set(playerId, newPlayer);
            
            // Send player their ID and current game state
            sendTo(ws, {
                type: 'joined',
                playerId,
                player: newPlayer,
                players: Array.from(players.values()),
                arena: { width: ARENA_WIDTH, height: ARENA_HEIGHT }
            });
            
            // Notify others
            broadcast({ type: 'playerJoined', player: newPlayer }, playerId);
            console.log(`${newPlayer.name} joined the game`);
            break;
            
        case 'move':
            const player = players.get(playerId);
            if (player && player.health > 0) {
                player.x = Math.max(15, Math.min(ARENA_WIDTH - 15, data.x));
                player.y = Math.max(15, Math.min(ARENA_HEIGHT - 15, data.y));
                player.angle = data.angle;
            }
            break;
            
        case 'shoot':
            const shooter = players.get(playerId);
            if (shooter && shooter.health > 0 && shooter.ammo > 0) {
                shooter.ammo--;
                const projectile = {
                    id: ++projectileId,
                    ownerId: playerId,
                    x: shooter.x,
                    y: shooter.y,
                    vx: Math.cos(data.angle) * 12,
                    vy: Math.sin(data.angle) * 12,
                    damage: 2
                };
                projectiles.push(projectile);
                broadcast({ type: 'projectile', projectile });
            }
            break;
            
        case 'respawn':
            const deadPlayer = players.get(playerId);
            if (deadPlayer && deadPlayer.health <= 0) {
                const respawn = getSpawnPosition();
                deadPlayer.x = respawn.x;
                deadPlayer.y = respawn.y;
                deadPlayer.health = deadPlayer.maxHealth;
                deadPlayer.ammo = deadPlayer.maxAmmo;
                broadcast({ type: 'playerRespawned', player: deadPlayer });
            }
            break;
    }
}

// Get random player color
function getRandomColor() {
    const colors = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e91e63', '#00bcd4'];
    return colors[Math.floor(Math.random() * colors.length)];
}

// Game loop
function gameLoop() {
    const now = Date.now();
    
    // Update projectiles
    for (let i = projectiles.length - 1; i >= 0; i--) {
        const p = projectiles[i];
        p.x += p.vx;
        p.y += p.vy;
        
        // Remove if out of bounds
        if (p.x < 0 || p.x > ARENA_WIDTH || p.y < 0 || p.y > ARENA_HEIGHT) {
            projectiles.splice(i, 1);
            broadcast({ type: 'projectileRemoved', id: p.id });
            continue;
        }
        
        // Check collision with players
        for (const [id, player] of players) {
            if (id === p.ownerId || player.health <= 0) continue;
            
            const dx = player.x - p.x;
            const dy = player.y - p.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            
            if (dist < 20) { // Hit!
                player.health -= p.damage;
                projectiles.splice(i, 1);
                
                if (player.health <= 0) {
                    player.health = 0;
                    player.deaths++;
                    const killer = players.get(p.ownerId);
                    if (killer) {
                        killer.kills++;
                        broadcast({ type: 'kill', killerId: p.ownerId, killerName: killer.name, victimId: id, victimName: player.name });
                    }
                }
                
                broadcast({ type: 'hit', playerId: id, health: player.health, projectileId: p.id });
                break;
            }
        }
    }
    
    // Reload ammo (1 shot every 3 seconds)
    for (const [id, player] of players) {
        if (player.ammo < player.maxAmmo && now - player.lastReload >= 3000) {
            player.ammo++;
            player.lastReload = now;
            const ws = Array.from(wss.clients).find(c => c.playerId === id);
            if (ws) sendTo(ws, { type: 'reload', ammo: player.ammo });
        }
    }
    
    // Broadcast game state
    if (players.size > 0) {
        broadcast({
            type: 'state',
            players: Array.from(players.values()).map(p => ({
                id: p.id,
                name: p.name,
                x: p.x,
                y: p.y,
                angle: p.angle,
                health: p.health,
                ammo: p.ammo,
                kills: p.kills,
                color: p.color
            })),
            projectiles: projectiles.map(p => ({ id: p.id, x: p.x, y: p.y }))
        });
    }
}

// Start game loop
setInterval(gameLoop, 1000 / TICK_RATE);

// Start server
server.listen(PORT, () => {
    console.log(`🎮 Interplay Arena server running on port ${PORT}`);
});
