const scoreMapping = {
    4: 1000, // Saucer
    3: 20,
    2: 50,
    1: 100
};
const MAX_GAMEPAD_PLAYERS = 4; // the HUD has elements for gamepads 0-3 only
const MAX_FRAME_TIME = 0.1; // seconds; longer frames (e.g. a hidden tab) are clamped
const EXPLOSION_LIGHT_FADE = 2; // seconds
// Every bullet (3 per player), explosion, engine glow and the saucer borrow a light from this pool.
// 5 players x (3 bullets + 1 engine) + 1 saucer = 21, leaving the rest for explosions.
const LIGHT_POOL_SIZE = 32;
const UNIFORMS_PER_POINT_LIGHT = 4; // fragment uniform vectors used per point light by the lit materials
const RESERVED_FRAGMENT_UNIFORMS = 64; // left for the materials' other uniforms
const CAMERA_VIEW_SIZE = 20;
const audioContext = new (window.AudioContext || window.webkitAudioContext)(), shotDelay = 0.1; // seconds
const loader = new THREE.OBJLoader();
let scene, camera, renderer, asteroidGroup, starField,
    level = 1, blinkDuration = 0.2, maxSpeed = 1;
let clock = new THREE.Clock();
let startScreen = true, endScreen = false;
let partyMode = false, debugMode = false;
let animationFrameId = null, screenLoopFrameId = null;
const MUSIC_CHECK_INTERVAL = 1000; // ms between checks of the music player
let lastMusicCheck = 0;

let lightPool; // created per scene by init()
let explosionLights = []; // {light, life} entries for fading explosion lights
let saucer, player, players = new Map();

// Shared resources, created once and reused by every bullet and asteroid.
const bulletGeometry = new THREE.SphereGeometry(0.1, 8, 8);
const bulletMaterial = new THREE.MeshPhongMaterial({color: 0xff0000});
const asteroidMaterial = new THREE.MeshLambertMaterial({color: 0x8B4513});
const asteroidGeometries = {};
const spawnSequence = generateSpiralSequence(12);
const thrustColor = new THREE.Color(0xff6600);
// Scratch objects reused every frame instead of allocating new ones
const tmpOffset = new THREE.Vector3();
const tmpThrustVelocity = new THREE.Vector3();
const tmpThrustPosition = new THREE.Vector3();

resetReadyPanel();
document.getElementById("playerStatus").style.display = "flex";

const keysPressed = {};
document.addEventListener('keydown', (event) => {
    keysPressed[event.key] = true;
    if (!event.repeat) handleToggleKey(event.key);
});
document.addEventListener('keyup', (event) => keysPressed[event.key] = false);
window.addEventListener('resize', onWindowResize, false);
let playerModel, pmUrl = "models/a-tri.obj";

/**
 * Handles keys that toggle a setting once per key press (not once per frame while held).
 * @param {string} key - The `KeyboardEvent.key` value.
 */
function handleToggleKey(key) {
    if (startScreen || endScreen || !player || !player.ready) return;
    switch (key) {
        case 'c':
            partyMode = !partyMode;
            break;
        case 'd':
            debugMode = !debugMode;
            document.getElementById("debug").style.display = debugMode ? "flex" : "none";
            break;
        case 'i':
            if (debugMode) {
                player.isInvulnerable = !player.isInvulnerable;
                if (!player.isInvulnerable) player.invulnerableTimePassed = 0;
            }
            break;
    }
}

// Add event listeners for gamepad connection and disconnection
window.addEventListener('gamepadconnected', (event) => {
    console.log('Gamepad connected:', event.gamepad);
    if (event.gamepad.index >= MAX_GAMEPAD_PLAYERS) {
        console.warn(`Only gamepads 0-${MAX_GAMEPAD_PLAYERS - 1} can play; ignoring gamepad ${event.gamepad.index}`);
        return;
    }

    // Create a new player object for the connected gamepad
    const color = new THREE.Color(`hsl(${Math.random() * 360}, 100%, 50%)`);
    let newPlayer = new Player(color, event.gamepad.index);
    newPlayer.invulnerablePhase = new InvulnerablePhase(newPlayer);
    newPlayer.playerMesh.name = "player" + event.gamepad.index;

    // Add the new player to the players map
    players.set(event.gamepad.index, newPlayer);
});

window.addEventListener('gamepaddisconnected', (event) => {
    console.log('Gamepad disconnected:', event.gamepad);
    const removedPad = event.gamepad.index;

    // Find the player with the disconnected gamepad
    let playerObj = players.get(removedPad);

    if (playerObj !== undefined) {
        // Remove the player's objects from the scene (there is no scene before the first game starts)
        if (scene) {
            scene.remove(playerObj.playerMesh);
            lightPool.release(playerObj.thrustLight);
            playerObj.thrustLight = null;
            playerObj.bullets.forEach(removeBullet);
        }

        players.delete(removedPad);
        const pg = "player" + playerObj.gamepadIndex;
        document.getElementById(pg + "Score").style.display = "none";
        document.getElementById(pg + "Lives").style.display = "none";
    }
});

let shootingSound, explosionSound, warpSound, readySound;
loadSound('sounds/ready.mp3').then(buffer => readySound = buffer);
loadSound('sounds/laser.mp3').then(buffer => shootingSound = buffer);
loadSound('sounds/explosion.mp3').then(buffer => explosionSound = buffer);
loadSound('sounds/warp.mp3').then(buffer => warpSound = buffer);

/**
 * Gets every player: the keyboard player first, then the gamepad players.
 * @returns {Array<Player>} - All players, whether or not they are ready.
 */
function getAllPlayers() {
    return player ? [player, ...players.values()] : [...players.values()];
}

/**
 * Gets the localStorage key of a player's high score.
 * @param {Player} p - The player.
 * @returns {string} - The key.
 */
function highScoreKey(p) {
    return `player${p.gamepadIndex === null ? "KB" : p.gamepadIndex}Score`;
}

/**
 * Reads a stored high score.
 * @param {string} key - The localStorage key.
 * @returns {number} - The stored score, or 0 if there is none or storage is unavailable.
 */
function getHighScore(key) {
    try {
        const value = parseInt(localStorage.getItem(key), 10);
        return Number.isFinite(value) ? value : 0;
    } catch (e) {
        return 0;
    }
}

/**
 * Stores a high score, ignoring storage errors (e.g. private browsing).
 * @param {string} key - The localStorage key.
 * @param {number} score - The score to store.
 */
function setHighScore(key, score) {
    try {
        localStorage.setItem(key, String(score));
    } catch (e) {
        /* storage unavailable */
    }
}

/**
 * Resets the player ready panel to default state and updates high scores.
 */
function resetReadyPanel() {
    let i = -1;
    let statusPanels = document.getElementById('playerStatus')
        .querySelectorAll('.scoreDisplay');
    statusPanels.forEach(panel => {
        const p = i === -1 ? player : players.get(i);
        const key = `player${i === -1 ? "KB" : i}Score`;
        const hs = Math.max(getHighScore(key), p ? p.score : 0);
        panel.style.color = "white";
        panel.innerHTML = `<span style="color: red">Player ${i === -1 ? "KB" : i + 1} Not Ready</span><br>` +
            `High score: ${hs}`;
        i++;
    });
}

/**
 * Updates the player's score display based on the provided index and count.
 * @param {number} index - The index of the player.
 * @param {number} score - The score count to update.
 */
function updatePlayerScoreDisplay(index, score) {
    document.getElementById('player' + index + 'Score').innerText = 'P' + (index + 1) + ' Score: ' + score;
}

/**
 * Updates the player's lives display based on the provided index and count.
 * @param {number} index - The index of the player.
 */
function updatePlayerLivesDisplay(index) {
    let ll = players.get(index).lives;
    let ld = ll <= 0 ? 0 : ll - 1;
    document.getElementById('player' + index + 'Lives').innerText = 'P' + (index + 1) + ' Lives: ' + ld;
}

/**
 * Checks if the game music has finished playing, and if so, restarts it.
 */
function checkMusic() {
    let totalTime = document.querySelector("body > midi-player").shadowRoot
        .querySelector("div > div:nth-child(2) > span.total-time").innerText;
    let pos = document.querySelector("body > midi-player").shadowRoot
        .querySelector("div > div:nth-child(2) > span.current-time").innerText;
    if (pos === totalTime && document.querySelector("body > midi-player").shadowRoot
        .querySelector("div").classList.contains('stopped')) {
        document.querySelector("body > midi-player").shadowRoot.querySelector("div > button").click();
    }
}

/**
 * Runs checkMusic at most once per MUSIC_CHECK_INTERVAL, since it queries the player's shadow DOM.
 */
function checkMusicThrottled() {
    const now = performance.now();
    if (now - lastMusicCheck < MUSIC_CHECK_INTERVAL) return;
    lastMusicCheck = now;
    checkMusic();
}

/**
 * Schedules the start/end screen loop, unless it is already scheduled.
 */
function startScreenLoop() {
    if (screenLoopFrameId === null)
        screenLoopFrameId = requestAnimationFrame(screenLoop);
}

/**
 * Game loop that handles start and end screen updates.
 */
function screenLoop() {
    screenLoopFrameId = null;
    const d = Math.min(clock.getDelta(), MAX_FRAME_TIME);
    handleGamepadInput(d);
    updateKBPlayer(d);
    if (!startScreen && !endScreen) {
        checkMusicThrottled();
        return;
    }
    startScreenLoop();
}

window.onload = () => {
    document.getElementById('startScreen').style.display = 'flex';
    document.getElementById('startButton').addEventListener('click', startGame);
    document.getElementById('restartButton').addEventListener('click', restartGame);

    const createKeyboardPlayer = () => {
        player = new Player(0x00FF00, null);
        player.lives = 0;
        player.invulnerablePhase = new InvulnerablePhase(player);
        startScreenLoop();
    };
    loader.load(
        pmUrl,
        function (obj) {
            playerModel = obj.clone();
            createKeyboardPlayer();
        },
        function (xhr) {
            console.log(pmUrl + ' ' + (xhr.loaded / xhr.total * 100) + '% loaded');
        },
        function (err) {
            // Fall back to the built-in cone model so the game is still playable
            console.error('Could not load ' + pmUrl, err);
            createKeyboardPlayer();
        });
};

/**
 * Validates a (possibly relative) URL and returns its absolute form.
 * @param {string} baseUrl - The URL to validate.
 * @returns {string} - The validated absolute URL.
 */
function buildValidatedUrl(baseUrl) {
    try {
        if (baseUrl.includes('../') || /%2e%2e/i.test(baseUrl)) {
            throw new Error('Invalid path');
        }
        const url = new URL(baseUrl, window.location.href);
        const allowedDomains = [window.location.hostname];
        if (!allowedDomains.includes(url.hostname)) {
            throw new Error('Invalid host');
        }
        if (!['http:', 'https:'].includes(url.protocol)) {
            throw new Error('Invalid protocol');
        }
        return url.href;
    } catch {
        throw new Error('Invalid URL');
    }
}

/**
 * Loads a sound from the specified URL and decodes it into an AudioBuffer.
 * @param {string} url - The URL of the sound file.
 * @returns {Promise<AudioBuffer>} - A promise that resolves to the decoded audio buffer.
 */
function loadSound(url) {
    return fetch(buildValidatedUrl(url))
        .then(response => response.arrayBuffer())
        .then(arrayBuffer => audioContext.decodeAudioData(arrayBuffer));
}

/**
 * Plays the provided sound buffer.
 * @param {AudioBuffer} buffer - The audio buffer to play. Ignored if it has not finished loading.
 */
function playSound(buffer) {
    if (!buffer) return;
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    source.start();
}

/**
 * Starts the game, hiding the start screen and initiating game functions.
 */
function startGame() {
    document.getElementById('startScreen').style.display = 'none';
    if (startScreen) {
        document.querySelector("body > midi-player").shadowRoot.querySelector("div > button").click();
        startScreen = false;
    }
    init();
}

/**
 * Restarts the game, resetting all relevant parameters and settings.
 */
function restartGame() {
    document.getElementById('gameOverScreen').style.display = 'none';
    level = 1;
    endScreen = false;
    getAllPlayers().forEach((p) => {
        p.lives = 0;
        p.score = 0;
        p.isInvulnerable = false;
        p.invulnerableTimePassed = 0;
        p.bullets = [];
    });
    init();
}

/**
 * Initializes the game, setting up the scene, players, and other components.
 */
function init() {
    // Stop any loop left over from the previous screen so two loops never run at once
    cancelAnimationFrame(animationFrameId);
    cancelAnimationFrame(screenLoopFrameId);
    screenLoopFrameId = null;

    Saucer.reset(); // before the scene and light pool are replaced

    document.getElementById("debug").style.display = debugMode ? "flex" : "none";
    document.getElementById("playerStatus").style.display = "none";
    setupCamera();
    setupRenderer();
    scene = new THREE.Scene();
    lightPool = new LightPool(scene, getLightPoolSize());
    scene.add(particleSystem);
    resetParticles();
    explosionLights = [];
    getAllPlayers().forEach(setupPlayer); // also hides the HUD of players that are not ready

    // Create and spawn saucers
    Saucer.spawnRandomly(scene, pickRandomPlayer(), 'models/saucer.obj');

    setupStarField();
    setupLighting();
    setupAsteroids();
    updateScoreDisplay();
    updateLivesDisplay();
    animate();
}

/**
 * Gets how many pooled lights to create: LIGHT_POOL_SIZE, or fewer if the GPU cannot fit that many in a shader.
 * @returns {number} - The pool size.
 */
function getLightPoolSize() {
    const maxUniforms = renderer.capabilities.maxFragmentUniforms;
    const fits = Math.floor((maxUniforms - RESERVED_FRAGMENT_UNIFORMS) / UNIFORMS_PER_POINT_LIGHT);
    return Math.max(4, Math.min(LIGHT_POOL_SIZE, fits));
}

/**
 * Sets the orthographic camera's frustum to match the window's aspect ratio.
 */
function fitCameraToWindow() {
    const cameraWidth = CAMERA_VIEW_SIZE * (window.innerWidth / window.innerHeight);
    camera.left = cameraWidth / -2;
    camera.right = cameraWidth / 2;
    camera.top = CAMERA_VIEW_SIZE / 2;
    camera.bottom = CAMERA_VIEW_SIZE / -2;
    camera.updateProjectionMatrix();
}

/**
 * Sets up the game camera with orthographic projection.
 */
function setupCamera() {
    camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
    camera.position.z = 50;
    fitCameraToWindow();
}

/**
 * Configures the renderer and appends it to the document body.
 */
function setupRenderer() {
    if (!renderer) {
        renderer = new THREE.WebGLRenderer({
            antialias: true
        });
        document.body.appendChild(renderer.domElement);
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); // sharp on high-DPI screens, capped for speed
    renderer.setSize(window.innerWidth, window.innerHeight);
}

/**
 * Generates a sequence of points in a spiral order.
 * @param {number} n - The number of points to generate.
 * @returns {Array<Array<number>>} - An array of [x, y] points.
 */
function generateSpiralSequence(n) {
    let direction = 0;
    let steps = 1;
    let x = 0,
        y = 0;
    let change = 0;
    let sequence = [[x, y]];

    while (sequence.length < n) {
        for (let i = 0; i < steps; i++) {
            if (sequence.length >= n) break;

            switch (direction) {
                case 0:
                    x++;
                    break;
                case 1:
                    y--;
                    break;
                case 2:
                    x--;
                    break;
                case 3:
                    y++;
                    break;
            }
            sequence.push([x, y]);
        }
        direction = (direction + 1) % 4;
        change++;

        if (change % 2 === 0)
            steps++;
    }
    return sequence;
}

/**
 * Sets up the star field in the game scene.
 */
function setupStarField() {
    if (starField) { // free the previous game's GPU resources
        starField.geometry.dispose();
        starField.material.dispose();
    }
    const starsGeometry = new THREE.BufferGeometry();
    const starsCount = 1000;
    const positions = new Float32Array(starsCount * 3);

    for (let i = 0; i < starsCount * 3; i += 3) {
        positions[i] = THREE.MathUtils.randFloatSpread(30);
        positions[i + 1] = THREE.MathUtils.randFloatSpread(30);
        positions[i + 2] = -100;
    }
    starsGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const starsMaterial = new THREE.ShaderMaterial({
        uniforms: {time: {value: 1.0}},
        vertexShader: `
varying vec3 vPosition;
void main() {
    vPosition = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 2.0; // Adjust point size here
}`,
        fragmentShader: `
uniform float time;
varying vec3 vPosition;
float random (vec2 st) {
    return fract(sin(dot(st.xy, vec2(12.9898,78.233))) * 43758.5453123);
}
void main() {
    float twinkling = sin(dot(vPosition, vec3(12.9898, 78.233, 54.53)) * 43758.5453 + time) * 0.5 + 0.5;
    vec3 vibrantColor = vec3(random(vPosition.xy + time), random(vPosition.yz + time),
     random(vPosition.xz + time));
    gl_FragColor = vec4(vibrantColor * twinkling, 1.0);
}`,
        blending: THREE.AdditiveBlending,
        transparent: true,
    });

    starField = new THREE.Points(starsGeometry, starsMaterial);
    scene.add(starField);
}

/**
 * Configures the lighting in the game scene.
 */
function setupLighting() {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.position.set(0, 1, 5);
    scene.add(light);
}

/**
 * Sets up asteroids in the game scene.
 */
function setupAsteroids() {
    asteroidGroup = new THREE.Group();
    scene.add(asteroidGroup);
    addAsteroids(3, level + 2);
}

/**
 * Handles window resize events, adjusting camera and renderer settings.
 */
function onWindowResize() {
    if (!camera || !renderer) return; // no game running yet
    fitCameraToWindow();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

/**
 * Updates the score display for the player and additional players.
 */
function updateScoreDisplay() {
    document.getElementById('playerScore').innerText = 'Score: ' + player.score;
    players.forEach((p, key) => {
        updatePlayerScoreDisplay(key, p.score);
    });
}

/**
 * Updates the lives display for the player and additional players.
 */
function updateLivesDisplay() {
    let ld = player.lives <= 0 ? 0 : player.lives - 1;
    document.getElementById('playerLives').innerText = 'Lives left: ' + ld;
    players.forEach((p, key) => {
        updatePlayerLivesDisplay(key);
    });
}

/**
 * Adds asteroids to the game scene.
 * @param {number} size - The size of the asteroids.
 * @param {number} number - The number of asteroids to add.
 * @param {THREE.Vector3} [pos] - The position to place the asteroids.
 * @returns {Array<THREE.Mesh>} - An array of new asteroids.
 */
function addAsteroids(size, number, pos) {
    const newAsteroids = [];
    const geometry = getAsteroidGeometry(size);
    for (let i = 0; i < number; i++) {
        const asteroid = new THREE.Mesh(geometry, asteroidMaterial);

        setPosition(asteroid, pos);
        setVelocity(asteroid);
        setRotation(asteroid);

        asteroid.size = size;
        asteroidGroup.add(asteroid);
        newAsteroids.push(asteroid);
    }
    return newAsteroids;
}

/**
 * Gets the (shared) geometry for an asteroid of a specified size.
 * @param {number} size - The size of the asteroid.
 * @returns {THREE.DodecahedronBufferGeometry} - The geometry of the asteroid.
 */
function getAsteroidGeometry(size) {
    if (!asteroidGeometries[size]) {
        const radius = {3: 2, 2: 1, 1: 0.5}[size];
        const geometry = new THREE.DodecahedronBufferGeometry(radius, 0);
        geometry.computeBoundingSphere(); // collision checks need it before the first render
        asteroidGeometries[size] = geometry;
    }
    return asteroidGeometries[size];
}

/**
 * Sets the position of an asteroid.
 * @param {THREE.Mesh} as - The asteroid to position.
 * @param {THREE.Vector3} [pos] - The position to set.
 */
function setPosition(as, pos) {
    if (!pos) {
        const edge = Math.floor(Math.random() * 4);
        const pos = Math.random() * 20 - 10;
        switch (edge) {
            case 0:
                as.position.set(pos, 10, 0);
                break;
            case 1:
                as.position.set(10, pos, 0);
                break;
            case 2:
                as.position.set(pos, -10, 0);
                break;
            case 3:
                as.position.set(-10, pos, 0);
                break;
        }
    } else {
        as.position.x = pos.x + (Math.random() - 0.5) * 2;
        as.position.y = pos.y + (Math.random() - 0.5) * 2;
    }
}

/**
 * Sets the velocity of an asteroid, in units per frame at 60 fps.
 * @param {THREE.Mesh} a - The asteroid to set velocity for.
 */
function setVelocity(a) {
    a.velocity = new THREE.Vector3(
        (Math.random() - 0.5) * 0.1,
        (Math.random() - 0.5) * 0.1,
        0);
}

/**
 * Sets the rotation of an asteroid.
 * @param {THREE.Mesh} as - The asteroid to set rotation for.
 */
function setRotation(as) {
    as.rotationSpeed = {
        x: (Math.random() < 0.5 ? 1 : -1) * (Math.random() * 0.05 + 0.5), // Random rotation along the x-axis
        y: (Math.random() < 0.5 ? 1 : -1) * (Math.random() * 0.05 + 0.5), // Random rotation along the y-axis
        z: 0, // No spin along the z-axis
    };
}

/**
 * Updates the score for a specified player.
 * @param {number} value - The scoreMapping key (asteroid size, or 4 for a saucer).
 * @param {Object} owner - The player object to update.
 */
function updateScore(value, owner) {
    owner.score += scoreMapping[value] || 0;
    while (owner.score >= (10000 * (owner.livesGranted + 1))) {
        owner.lives++;
        owner.livesGranted++;
    }

    // Update displays
    updateScoreDisplay();
    updateLivesDisplay();
}

/**
 * Causes an asteroid to explode, creating smaller asteroids if applicable.
 * @param {THREE.Mesh} as - The asteroid to explode.
 * @param {Object} owner - The player responsible for the explosion.
 */
function explodeAsteroid(as, owner) {
    const velocityIncreaseFactor = 1.6;

    updateScore(as.size, owner);

    if (as.size > 1) {
        const newSize = as.size - 1;
        const newAsteroids = addAsteroids(newSize, 2, as.position);
        newAsteroids.forEach(newAsteroid => {
            newAsteroid.velocity.multiplyScalar(velocityIncreaseFactor);
        });
    }
    createNewParticles(as.position, as.size, partyMode);
    asteroidGroup.remove(as);
    playSound(explosionSound);

    // A pooled light at the asteroid's position, faded out by updateExplosionLights
    const explosionLight = lightPool.acquire(0xffffff, 5, 20, as.position);
    if (explosionLight)
        explosionLights.push({light: explosionLight, life: EXPLOSION_LIGHT_FADE});
}

/**
 * Fades explosion lights and returns the expired ones to the pool.
 * @param {number} d - The time elapsed since the last frame.
 */
function updateExplosionLights(d) {
    explosionLights = explosionLights.filter((entry) => {
        entry.life -= d;
        if (entry.life <= 0) {
            lightPool.release(entry.light);
            return false;
        }
        entry.light.intensity = 5 * entry.life / EXPLOSION_LIGHT_FADE;
        return true;
    });
}

/**
 * Creates a player mesh based on the provided colour.
 * @param {THREE.Color|number} color - The colour of the player mesh.
 * @returns {THREE.Mesh} - The created player mesh.
 */
function createPlayerMesh(color) {
    const geometry = playerModel ?
        playerModel.children[0].geometry.clone().scale(0.05, 0.05, 0.05) :
        new THREE.ConeGeometry(0.5, 1, 32);
    geometry.computeBoundingSphere(); // collision checks need it before the first render
    return new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
        color: color
    }));
}

/**
 * Creates a thrust trail behind a player from pooled particles and a pooled engine light.
 * @param {Player} p - The player object to create thrust trail for.
 */
function createThrustTrail(p) {
    const particleCount = 3; // Number of particles to create for each thrust, adjust as needed

    // The base of the ship, in world space
    tmpOffset.set(0, -0.75, 0).applyQuaternion(p.playerMesh.quaternion);
    tmpThrustPosition.set(p.playerMesh.position.x + tmpOffset.x, p.playerMesh.position.y + tmpOffset.y, 0);

    for (let i = 0; i < particleCount; i++) {
        // Give the particles an initial velocity with reduced spread
        tmpThrustVelocity.set(
            (Math.random() - 0.5) * 0.2, // Reduce the randomness in x component
            -0.5 - Math.random() * 0.1, // Make y component more consistent and downward
            0
        ).applyQuaternion(p.playerMesh.quaternion);
        createParticle(tmpThrustPosition, tmpThrustVelocity, 0.5, thrustColor, 0.6, true);
    }

    // Each thrusting player holds one engine light, which is moved and re-lit while thrust continues
    if (!p.thrustLight)
        p.thrustLight = lightPool.acquire(thrustColor, 1, 5);
    if (p.thrustLight) {
        p.thrustLight.position.copy(tmpThrustPosition);
        p.thrustLight.intensity = 1;
        p.thrustLightLife = 0.3; // Set light life to 300ms
    }
}

/**
 * Returns engine lights whose glow has expired to the pool.
 * @param {number} d - The time elapsed since the last frame.
 */
function updateThrustLights(d) {
    getAllPlayers().forEach((p) => {
        if (p.thrustLight) {
            p.thrustLightLife -= d;
            if (p.thrustLightLife <= 0) {
                lightPool.release(p.thrustLight);
                p.thrustLight = null;
            }
        }
    });
}
/**
 * Removes a bullet's mesh from the scene and returns its light to the pool.
 * @param {{mesh: THREE.Mesh, light: THREE.PointLight|null}} bullet - The bullet to remove.
 */
function removeBullet(bullet) {
    scene.remove(bullet.mesh);
    lightPool.release(bullet.light);
}

/**
 * Shoots a bullet from the player's position.
 * @param {Player} p - The player object that shoots.
 */
function shoot(p) {
    if (p === null || p === undefined) {
        console.error("shoot() got NULL player");
        return;
    }
    // Check if there are already 3 bullets, exit if so
    if (p.bullets.length >= 3) {
        return;
    }

    // Check if enough time has passed since the last shot
    if (p.shotClock.getElapsedTime() < shotDelay) {
        return; // Delay not met, exit the function
    }

    // Reset the clock for the next shot
    p.shotClock.start();

    const bulletMesh = new THREE.Mesh(bulletGeometry, bulletMaterial);
    tmpOffset.set(0, 1, 0).applyQuaternion(p.playerMesh.quaternion);
    bulletMesh.position.set(p.playerMesh.position.x + tmpOffset.x,
        p.playerMesh.position.y + tmpOffset.y,
        p.playerMesh.position.z + tmpOffset.z);

    // Velocity is in units per frame at 60 fps
    let velocity = new THREE.Vector3(0, 0.5, 0);
    velocity.applyQuaternion(p.playerMesh.quaternion);
    bulletMesh.velocity = velocity;

    // A pooled point light follows the bullet (see updateBullets); null if every light is in use
    const bulletLight = lightPool.acquire(0xff0000, 2, 10, bulletMesh.position);

    p.bullets.push({
        mesh: bulletMesh,
        light: bulletLight,
        life: 0.38
    });

    scene.add(bulletMesh);
    playSound(shootingSound);
}

/**
 * Processes and updates the high scores and local storage.
 * @returns {string} - The formatted high score display string.
 */
function processHighScores() {
    const newHighScores = new Set();
    getAllPlayers().forEach((p) => {
        const key = highScoreKey(p);
        if (p.score > getHighScore(key)) {
            setHighScore(key, p.score);
            newHighScores.add(p);
        }
        p.ready = false;
        p.shotClock.start();
    });

    const row = (label, p) =>
        `<li><span class="score-left">${label}</span><span class="score-right">${p.score}</span>` +
        (newHighScores.has(p) ? `<br><span class="animated-rainbow-text">New high score!</span>` : "") +
        `</li>`;

    let fs = `Game Over! Final scores:<br><ol>`;
    if (player.score !== 0)
        fs += row("KB Player", player);
    players.forEach(p => {
        fs += row(`Player ${p.gamepadIndex + 1}`, p);
    });
    return fs + `</ol>`;
}

/**
 * Ends the game and displays the game over screen.
 */
function endGame() {
    if (endScreen) return; // several players can die in the same frame

    getAllPlayers().forEach((p) => {
        if (p.lives <= 0) {
            p.ready = false;
            scene.remove(p.playerMesh);
        }
    });

    // If any player still has lives, return early from the function
    if (getAllPlayers().some(p => p.lives > 0))
        return;

    endScreen = true;
    let fs = processHighScores();
    resetReadyPanel();
    document.getElementById("finalScore").innerHTML = fs;
    document.getElementById("gameOverScreen").style.display = "flex";
    document.getElementById("playerStatus").style.display = "flex";
    startScreenLoop();
}

/**
 * Checks if a player collides with an asteroid.
 * @param {THREE.Mesh} asteroid - The asteroid to check collision with.
 * @param {number} rad - The radius of the asteroid.
 * @param {Player} p - The player object to check collision for.
 * @returns {boolean} - True if there is a collision, false otherwise.
 */
function checkAsteroidCollision(asteroid, rad, p) {
    if (!p.ready || p.isInvulnerable || p.playerMesh.geometry.boundingSphere === null)
        return false;
    const playerRadius = p.playerMesh.geometry.boundingSphere.radius || 0;
    const reach = rad + playerRadius;
    return p.playerMesh.position.distanceToSquared(asteroid.position) < reach * reach;
}

/**
 * Checks for collisions between players and asteroids.
 */
function checkPlayerAsteroidCollisions() {
    const everyone = getAllPlayers(); // once per frame, not once per asteroid
    // Iterate over a copy: exploding an asteroid removes it from the group
    asteroidGroup.children.slice().forEach((asteroid) => {
        if (asteroid.geometry.boundingSphere === null)
            return;
        const asteroidRadius = asteroid.geometry.boundingSphere.radius;
        const collisionBuffer = everyone.filter(p => checkAsteroidCollision(asteroid, asteroidRadius, p));

        if (collisionBuffer.length > 0) {
            let randomIndex = Math.floor(Math.random() * collisionBuffer.length);
            destroyPlayer(collisionBuffer[randomIndex], asteroid);
        }
    });
    if (debugMode)
        document.getElementById('dbgInvul').innerText = 'Invulnerable time: ' + player.invulnerableTimePassed;
}

/**
 * Vibrates a player's gamepad, if it has one that supports it.
 * @param {Player} p - The player.
 */
function rumble(p) {
    if (p.gamepadIndex === null) return;
    try {
        const gamepad = navigator.getGamepads()[p.gamepadIndex];
        const actuator = gamepad && gamepad.vibrationActuator;
        if (!actuator) return;
        actuator.playEffect("dual-rumble", {
            startDelay: 0,
            duration: 200,
            weakMagnitude: 1.0,
            strongMagnitude: 1.0,
        }).catch(() => { /* rumble not supported */ });
    } catch (e) {
        /* rumble not supported */
    }
}

/**
 * Takes a life from a player, then respawns them or ends the game.
 * @param {Player} p - The player that was hit.
 * @returns {boolean} - True if the player has no lives left.
 */
function damagePlayer(p) {
    p.lives--;
    updateLivesDisplay();
    rumble(p);

    if (p.lives <= 0) {
        endGame();
        return true;
    }
    p.isInvulnerable = true;
    p.invulnerableTimePassed = 0;
    p.invulnerablePhase.reset();
    createNewParticles(p.playerMesh.position, 3, partyMode);
    p.playerMesh.position.set(0, 0, 0);
    p.playerMesh.material.color.set(0xFFD700); // Gold color
    p.velocity.set(0, 0, 0);
    return false;
}

/**
 * Destroys the player and handles their life count and respawn.
 * @param {Player} p - The player object to destroy.
 * @param {THREE.Mesh} as - The asteroid that collides with the player.
 */
function destroyPlayer(p, as) {
    explodeAsteroid(as, p);
    damagePlayer(p);
}

/**
 * Checks if all asteroids have been cleared; if so, advances the level.
 */
function checkAsteroidsCleared() {
    if (asteroidGroup.children.length === 0) {
        level++;
        addAsteroids(3, level + 3);
        Saucer.spawnRandomly(scene, pickRandomPlayer(), 'models/saucer.obj');
    }
}

/**
 * Checks for collisions between bullets and asteroids.
 */
function checkBulletAsteroidCollisions() {
    getAllPlayers().forEach((p) => {
        p.bullets = p.bullets.filter((bullet) => {
            const asteroid = asteroidGroup.children.find(a => {
                const sphere = a.geometry.boundingSphere;
                return sphere !== null && bullet.mesh.position.distanceToSquared(a.position) < sphere.radius * sphere.radius;
            });
            if (!asteroid) return true;

            explodeAsteroid(asteroid, p);
            removeBullet(bullet);
            return false;
        });
    });
}

/**
 * Picks a random ready player from the game.
 * @returns {Player} - The randomly selected player, or the keyboard player if none is ready.
 */
function pickRandomPlayer() {
    const candidates = getAllPlayers().filter(p => p.ready);
    if (candidates.length === 0)
        return player;
    return candidates[Math.floor(Math.random() * candidates.length)];
}

/**
 * Freezes the movement of all asteroids in the game.
 */
function freezeAsteroids() {
    asteroidGroup.children.forEach((asteroid) => {
        asteroid.velocity.set(0, 0, 0);
    });
}

/**
 * Checks for collisions between a particle and the asteroids and alters the asteroids' course.
 * @param {Object} ptl - The particle to check collision for.
 * @param {number} delta - The time elapsed since the last frame.
 */
function checkParticleAsteroidCollisions(ptl, delta) {
    asteroidGroup.children.forEach((asteroid) => {
        if (asteroid.geometry.boundingSphere === null) {
            asteroid.geometry.computeBoundingSphere();
        }
        const asteroidRadius = asteroid.geometry.boundingSphere.radius;

        if (ptl.position.distanceToSquared(asteroid.position) < asteroidRadius * asteroidRadius) {
            alterAsteroidCourse(asteroid, ptl.velocity, delta * 60);
        }
    });
}

/**
 * Alters the course of an asteroid with a given force.
 * @param {THREE.Mesh} asteroid - The asteroid to alter.
 * @param {THREE.Vector3} force - The force to apply.
 * @param {number} [step] - Frames at 60 fps covered by this update (1 = one frame).
 */
function alterAsteroidCourse(asteroid, force, step = 1) {
    if (!asteroid.velocity) {
        asteroid.velocity = new THREE.Vector3();
    }
    asteroid.velocity.addScaledVector(force, 0.001 * step);
}

/**
 * Updates the positions and states of all bullets.
 * @param {number} d - The time elapsed since the last frame.
 */
function updateBullets(d) {
    const step = d * 60; // bullet speed is in units per frame at 60 fps
    getAllPlayers().forEach((p) => {
        p.bullets = p.bullets.filter((bullet) => {
            bullet.life -= d;
            if (bullet.life <= 0) {
                removeBullet(bullet);
                return false;
            }
            bullet.mesh.position.addScaledVector(bullet.mesh.velocity, step);
            wrapPosition(bullet.mesh);
            if (bullet.light) bullet.light.position.copy(bullet.mesh.position);
            return true;
        });
    });
}

/**
 * Wraps the position of an object within the game field boundaries.
 * @param {THREE.Object3D} obj - The object to wrap position for.
 */
function wrapPosition(obj) {
    obj.position.x = THREE.MathUtils.euclideanModulo(obj.position.x + 10, 20) - 10;
    obj.position.y = THREE.MathUtils.euclideanModulo(obj.position.y + 10, 20) - 10;
}

/**
 * Warps the player to a random position within the play field bounds.
 * @param {Player} p - The player object to warp.
 */
function warpPlayer(p) {
    const playFieldBounds = {
        xMin: -8,
        xMax: 8,
        yMin: -8,
        yMax: 8
    };

    const randomX = Math.random() * (playFieldBounds.xMax - playFieldBounds.xMin) + playFieldBounds.xMin;
    const randomY = Math.random() * (playFieldBounds.yMax - playFieldBounds.yMin) + playFieldBounds.yMin;

    p.playerMesh.position.set(randomX, randomY, 0);
    p.warpDelay = 0;
    playSound(warpSound);
}

/**
 * Updates the positions and rotations of all asteroids.
 * @param {number} delta - The time elapsed since the last frame.
 */
function updateAsteroids(delta) {
    const step = delta * 60; // velocity is in units per frame at 60 fps
    asteroidGroup.children.forEach((asteroid) => {
        asteroid.position.addScaledVector(asteroid.velocity, step);
        wrapPosition(asteroid);
        asteroid.rotation.x += asteroid.rotationSpeed.x * delta;
        asteroid.rotation.y += asteroid.rotationSpeed.y * delta;
        asteroid.rotation.z += asteroid.rotationSpeed.z * delta;
    });
}

/**
 * Main animation loop that updates game elements and renders the scene.
 */
function animate() {
    if (endScreen) return;
    const rawDelta = clock.getDelta(); // Time since last frame
    const d = Math.min(rawDelta, MAX_FRAME_TIME);

    if (debugMode && rawDelta > 0)
        document.getElementById("fps").innerText = "FPS:" + Math.floor(1 / rawDelta);
    starField.material.uniforms.time.value += d;

    Saucer.updateSpawner(d);
    if (saucer) {
        saucer.update(d, clock.elapsedTime * 1000);
    }

    handleGamepadInput(d);
    updateAsteroids(d);
    updateBullets(d);
    updateParticles(d);
    updateThrustLights(d);
    updateExplosionLights(d);
    checkBulletAsteroidCollisions();
    checkPlayerAsteroidCollisions();
    checkAsteroidsCleared();
    updateKBPlayer(d);
    checkMusicThrottled();

    renderer.render(scene, camera);
    if (!endScreen)
        animationFrameId = requestAnimationFrame(animate);
}
