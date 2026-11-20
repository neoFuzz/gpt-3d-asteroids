// End-to-end tests: serve the game, open it in headless Chrome and drive it like a player.
// Run with `npm test`. Set CHROME_PATH if Chrome is not in a standard location.
// The tests load three.js and the MIDI player from their CDNs, so they need internet access.
const {test, before, after, describe} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const CONTENT_TYPES = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
    '.mp3': 'audio/mpeg', '.obj': 'text/plain', '.mtl': 'text/plain', '.mid': 'audio/midi'
};
const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let server, browser, page, pageErrors = [];

function startServer() {
    return new Promise((resolve) => {
        const s = http.createServer((req, res) => {
            const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
            if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
                res.writeHead(404);
                return res.end();
            }
            res.writeHead(200, {'Content-Type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream'});
            fs.createReadStream(file).pipe(res);
        });
        s.listen(0, () => resolve(s));
    });
}

/**
 * Watches the game for one second and reports how many animate() callbacks ran in the same animation frame.
 * 1 means a single game loop; 2 or more means loops are stacked.
 */
const maxLoopsPerFrame = () => page.evaluate(() => new Promise(resolve => {
    const original = window.requestAnimationFrame;
    const perFrame = new Map();
    window.requestAnimationFrame = (callback) => original.call(window, (timestamp) => {
        if (callback === animate) perFrame.set(timestamp, (perFrame.get(timestamp) || 0) + 1);
        callback(timestamp);
    });
    setTimeout(() => {
        window.requestAnimationFrame = original;
        resolve({frames: perFrame.size, max: Math.max(0, ...perFrame.values())});
    }, 1000);
}));
/** Keeps the players alive and removes asteroid and saucer threats so a random hit cannot interfere with a test. */
const makeSafe = () => page.evaluate(() => {
    Saucer.reset();
    getAllPlayers().forEach(p => {
        p.lives = 3;
        p.isInvulnerable = false;
    });
    asteroidGroup.children.forEach(a => {
        a.position.set(9, 9, 0);
        a.velocity.set(0, 0, 0);
    });
});

before(async () => {
    const executablePath = CHROME_CANDIDATES.find(p => p && fs.existsSync(p));
    assert.ok(executablePath, 'Chrome not found. Set the CHROME_PATH environment variable.');

    server = await startServer();
    browser = await puppeteer.launch({
        executablePath,
        headless: 'new',
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
            '--autoplay-policy=no-user-gesture-required', '--no-sandbox']
    });
    page = await browser.newPage();
    await page.setViewport({width: 1200, height: 700});
    page.on('pageerror', e => pageErrors.push(e.message));
    page.on('error', e => pageErrors.push('page crashed: ' + e.message));
    page.on('console', m => {
        // favicon.ico is not part of the project
        if (m.type() === 'error' && !/404/.test(m.text())) pageErrors.push(m.text());
    });
    page.on('requestfailed', r => pageErrors.push('request failed: ' + r.url()));

    // A fake gamepad 0, driven through window.__pad
    await page.evaluateOnNewDocument(() => {
        window.__pad = {
            index: 0, id: 'fake', connected: true, mapping: 'standard',
            buttons: Array.from({length: 17}, () => ({pressed: false, value: 0})), axes: [0, 0, 0, 0]
        };
        navigator.getGamepads = () => [window.__pad];
    });
    await page.goto(`http://localhost:${server.address().port}/game.html`, {waitUntil: 'load'});
    await sleep(4000); // model, sounds and music player load
});

after(async () => {
    if (browser) await browser.close();
    if (server) server.close();
});

describe('start screen', () => {
    test('loads the CDN scripts (SRI hashes match) and creates the keyboard player', async () => {
        assert.equal(await page.evaluate(() => typeof THREE !== 'undefined' && typeof THREE.OBJLoader === 'function'), true);
        assert.equal(await page.evaluate(() => !!customElements.get('midi-player')), true);
        assert.equal(await page.evaluate(() => !!player && !!player.playerMesh), true);
    });

    test('adds gamepads 0-3 and ignores higher indexes', async () => {
        await page.evaluate(() => {
            window.dispatchEvent(Object.assign(new Event('gamepadconnected'), {gamepad: window.__pad}));
            window.dispatchEvent(Object.assign(new Event('gamepadconnected'), {gamepad: {index: 7}}));
        });
        assert.equal(await page.evaluate(() => players.size === 1 && players.has(0)), true);
    });

    test('players become ready and the start button starts the game', async () => {
        await page.keyboard.down('Enter');
        await sleep(150);
        await page.keyboard.up('Enter');
        await page.evaluate(() => {
            window.__pad.buttons[9].pressed = true;
        });
        await sleep(1500);
        await page.evaluate(() => {
            window.__pad.buttons[9].pressed = false;
        });
        assert.equal(await page.evaluate(() => player.ready && players.get(0).ready), true);

        await page.click('#startButton');
        await sleep(500);
        assert.equal(await page.evaluate(() => !startScreen && !endScreen && !!scene), true);
        assert.equal(await page.evaluate(() => player.lives === 3 && players.get(0).lives === 3), true);
        const pool = await page.evaluate(() => ({
            lights: scene.children.filter(c => c.isPointLight).length,
            idle: scene.children.filter(c => c.isPointLight && c.intensity === 0).length,
            size: lightPool.free.length
        }));
        assert.equal(pool.lights, pool.size, 'the pool lights are all created up front');
        assert.equal(pool.idle, pool.size, 'idle lights are switched off');
    });
});

describe('gameplay', () => {
    test('runs a single game loop', async () => {
        await sleep(3000); // the first frames compile shaders, which is slow on the software renderer
        const loops = await maxLoopsPerFrame();
        assert.ok(loops.frames > 20, `game loop is running: ${loops.frames} frames in 1s`);
        assert.equal(loops.max, 1);
    });

    test('checks the music player about once per second, not every frame', async () => {
        const calls = await page.evaluate(() => new Promise(resolve => {
            const original = window.checkMusic;
            let n = 0;
            window.checkMusic = () => {
                n++;
                return original();
            };
            setTimeout(() => {
                window.checkMusic = original;
                resolve(n);
            }, 3100);
        }));
        assert.ok(calls >= 2 && calls <= 4, `checkMusic ran ${calls} times in 3.1s`);
    });
    test('keyboard player thrusts, fires at most 3 bullets and is speed-limited', async () => {
        await makeSafe();
        await page.keyboard.down('ArrowUp');
        await page.keyboard.down(' ');
        await sleep(300);
        const lights = await page.evaluate(() => {
            const all = scene.children.filter(c => c.isPointLight);
            return {total: all.length, lit: all.filter(l => l.intensity > 0).length, size: getLightPoolSize()};
        });
        await sleep(300);
        await page.keyboard.up('ArrowUp');
        await page.keyboard.up(' ');
        const state = await page.evaluate(() => ({
            moved: player.playerMesh.position.length() > 0.05,
            thrust: particles.some(p => p.isActive && p.pushesAsteroids),
            drawn: particleGeometry.drawRange.count,
            bullets: player.bullets.length,
            speed: player.velocity.length(),
            maxSpeed: maxSpeed
        }));
        assert.equal(state.moved, true);
        assert.equal(state.thrust, true, 'thrust particles come from the particle pool');
        assert.ok(state.drawn > 0, 'only live particles are drawn, and there are some');
        assert.ok(state.bullets <= 3);
        assert.ok(state.speed <= state.maxSpeed + 1e-6);
        assert.equal(lights.total, lights.size, 'the number of lights in the scene never changes');
        assert.ok(lights.lit >= 2, `engine and bullet lights are lit while in use (${lights.lit} lit)`);
    });
    test('a gamepad bullet that hits an asteroid is removed and scores', async () => {
        await makeSafe();
        const result = await page.evaluate(async () => {
            const p = players.get(0);
            const nextFrame = () => new Promise(r => requestAnimationFrame(r));
            p.shotClock.start();
            window.__pad.buttons[0].pressed = true;
            for (let i = 0; i < 60 && p.bullets.length === 0; i++) await nextFrame();
            window.__pad.buttons[0].pressed = false;
            if (p.bullets.length === 0) return {fired: false};

            // Use the biggest asteroid and put it where the bullet will be next frame
            const asteroid = asteroidGroup.children.reduce((a, b) => (b.size > a.size ? b : a));
            const bullet = p.bullets[0].mesh;
            asteroid.position.copy(bullet.position).add(bullet.velocity);
            const before = p.bullets.length;
            for (let i = 0; i < 5; i++) await nextFrame();
            return {fired: true, before, after: p.bullets.length, score: p.score};
        });
        assert.equal(result.fired, true, 'gamepad should have fired');
        assert.ok(result.after < result.before, 'bullet should be removed after the hit');
        assert.ok(result.score > 0);
    });
    test('bullets expire', async () => {
        await sleep(800);
        assert.equal(await page.evaluate(() => getAllPlayers().every(p => p.bullets.length === 0)), true);
    });

    test('lights go back to the pool and idle particles are not drawn', async () => {
        await makeSafe(); // also removes the saucer, which legitimately holds a light
        await sleep(2500); // explosion lights fade over 2s, particles live under 1s
        const state = await page.evaluate(() => ({
            free: lightPool.free.length,
            size: getLightPoolSize(),
            total: scene.children.filter(c => c.isPointLight).length,
            lit: scene.children.filter(c => c.isPointLight && c.intensity > 0).length,
            drawn: particleGeometry.drawRange.count
        }));
        assert.equal(state.free, state.size, 'every borrowed light was returned');
        assert.equal(state.total, state.size);
        assert.equal(state.lit, 0);
        assert.equal(state.drawn, 0);
    });
    test('gamepad warp moves only that player', async () => {
        await makeSafe();
        const result = await page.evaluate(async () => {
            const gamepadPlayer = players.get(0);
            player.playerMesh.position.set(0, 0, 0);
            player.velocity.set(0, 0, 0);
            gamepadPlayer.playerMesh.position.set(1, 1, 0);
            gamepadPlayer.velocity.set(0, 0, 0);
            player.warpDelay = 5;
            gamepadPlayer.warpDelay = 5;
            window.__pad.buttons[1].pressed = true;
            await new Promise(r => setTimeout(r, 100));
            window.__pad.buttons[1].pressed = false;
            return {keyboardMoved: player.playerMesh.position.length() > 0.5, gamepadWarped: gamepadPlayer.warpDelay < 1};
        });
        assert.equal(result.gamepadWarped, true);
        assert.equal(result.keyboardMoved, false);
    });

    test('a hit makes the ship invulnerable with a numeric, increasing timer, then it recovers', async () => {
        await makeSafe();
        await page.evaluate(() => {
            player.warpDelay = 5;
            damagePlayer(player);
        });
        await sleep(500);
        const during = await page.evaluate(() => ({
            t: player.invulnerableTimePassed, on: player.isInvulnerable, lives: player.lives
        }));
        assert.equal(during.on, true);
        assert.equal(during.lives, 2);
        assert.ok(Number.isFinite(during.t) && during.t > 0.2, `timer: ${during.t}`);

        await page.evaluate(() => asteroidGroup.children.forEach(a => a.position.set(9, 9, 0)));
        await sleep(3200);
        assert.equal(await page.evaluate(() =>
            !player.isInvulnerable && player.playerMesh.visible && player.invulnerableTimePassed === 0), true);
    });

    test('an asteroid collision costs one life', async () => {
        await makeSafe();
        const result = await page.evaluate(async () => {
            player.playerMesh.position.set(0, 0, 0);
            const asteroid = asteroidGroup.children[0];
            asteroid.position.set(0, 0, 0);
            const before = player.lives;
            await new Promise(r => setTimeout(r, 150));
            return {before, after: player.lives};
        });
        assert.equal(result.after, result.before - 1);
    });

    test('the camera follows window resizes', async () => {
        await page.setViewport({width: 800, height: 400});
        await sleep(300);
        const cam = await page.evaluate(() => ({right: camera.right, top: camera.top}));
        await page.setViewport({width: 1200, height: 700});
        assert.ok(Math.abs(cam.right - 20) < 1e-6 && Math.abs(cam.top - 10) < 1e-6, JSON.stringify(cam));
    });
});

describe('saucer', () => {
    test('a pending spawn is not stacked, then spawns with a model and light', async () => {
        await makeSafe();
        await page.evaluate(() => {
            Saucer.reset();
            Saucer.spawnRandomly(scene, pickRandomPlayer(), 'models/saucer.obj');
        });
        assert.equal(await page.evaluate(() => {
            Saucer.spawnRandomly(scene, player, 'ignored');
            return saucerSpawn !== null && saucerSpawn.modelPath !== 'ignored';
        }), true);
        await page.evaluate(() => {
            saucerSpawn.timeLeft = 0.01;
        });
        await sleep(1200);
        assert.equal(await page.evaluate(() => !!saucer && !!saucer.model && !!saucer.light), true);
    });

    test('destroying it awards 1000 points and removes it', async () => {
        const before = await page.evaluate(() => player.score);
        await page.evaluate(() => saucer.explode(player));
        await sleep(300);
        assert.equal(await page.evaluate((b) => saucer === null && player.score >= b + 1000, before), true);
    });
});

describe('game over and restart', () => {
    test('ends once, stores high scores and shows the final scores', async () => {
        await page.evaluate(() => {
            getAllPlayers().forEach(p => {
                p.isInvulnerable = false;
                p.lives = 1;
            });
            damagePlayer(player);
            damagePlayer(players.get(0));
        });
        await sleep(500);
        assert.equal(await page.evaluate(() =>
            endScreen && document.getElementById('gameOverScreen').style.display === 'flex'), true);
        assert.equal(await page.evaluate(() => Number.isFinite(getHighScore('playerKBScore'))), true);
        assert.equal(await page.evaluate(() =>
            /Final scores/.test(document.getElementById('finalScore').innerHTML)), true);
    });

    test('restarting twice never stacks game loops', async () => {
        for (let i = 0; i < 2; i++) {
            await page.evaluate(() => {
                player.ready = true;
            });
            await page.click('#restartButton');
            await sleep(600);
            assert.equal(await page.evaluate(() => !endScreen && asteroidGroup.children.length > 0), true);
            const loops = await maxLoopsPerFrame();
            assert.ok(loops.frames > 20, `restart ${i + 1}: game loop is running`);
            assert.equal(loops.max, 1, `restart ${i + 1}: stacked loops`);

            if (i === 0) {
                await page.evaluate(() => {
                    getAllPlayers().forEach(p => {
                        p.isInvulnerable = false;
                        p.lives = 1;
                    });
                    damagePlayer(player);
                    damagePlayer(players.get(0));
                });
                await sleep(300);
            }
        }
    });
});

describe('page health', () => {
    test('no script errors or failed requests during the run', () => {
        assert.deepEqual(pageErrors, []);
    });
});
