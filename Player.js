/**
 * Class representing a Player.
 */
class Player {
    /**
     * Create a player.
     * @param {THREE.Color|number} color - The color of the player.
     * @param {number|null} gamepadIndex - The index of the gamepad associated with the player, null for the keyboard.
     */
    constructor(color, gamepadIndex) {
        this.mainColor = new THREE.Color(color);
        this.color = this.mainColor;
        this.gamepadIndex = gamepadIndex;
        this.velocity = new THREE.Vector3();
        this.rotationSpeed = 0.1;
        this.acceleration = 0.013;
        this.playerMesh = createPlayerMesh(this.mainColor);
        this.score = 0;
        this.isInvulnerable = false;
        this.invulnerableTimePassed = 0; // seconds
        this.invulnerablePhase = null;
        this.warpDelay = 0.5;
        this.warpHeld = false; // gamepad warp button state, used for edge detection
        this.lives = 0;
        this.bullets = [];
        this.livesGranted = 0;
        this.ready = false;
        this.shotClock = new THREE.Clock();
        this.thrustLight = null;
        this.thrustLightLife = 0;
    }
}

/**
 * Gets the id prefix of a player's HUD elements.
 * @param {Player} p - The player.
 * @returns {string} - The id prefix, e.g. "player" for the keyboard player or "player0".
 */
function getPlayerHudId(p) {
    return "player" + (p.gamepadIndex === null ? "" : p.gamepadIndex);
}

/**
 * Set up a player for the game.
 * @param {Player} p - The player to set up.
 */
function setupPlayer(p) {
    if (p === null || p === undefined) {
        console.error("setupPlayer error: NULL player");
        return;
    }
    const pg = getPlayerHudId(p);
    const scoreEl = document.getElementById(pg + "Score");
    const livesEl = document.getElementById(pg + "Lives");

    if (!p.ready) {
        scoreEl.style.display = "none";
        livesEl.style.display = "none";
        return;
    }
    if (p.gamepadIndex !== null && !players.has(p.gamepadIndex)) {
        console.log(`Player ${p.gamepadIndex} missing`);
        return;
    }
    if (p.playerMesh === null || p.playerMesh === undefined)
        p.playerMesh = createPlayerMesh(p.mainColor);

    const spawn = p.gamepadIndex !== null ? spawnSequence[p.gamepadIndex + 1] : [0, 0];
    p.playerMesh.position.set(spawn[0], spawn[1], 0);
    p.playerMesh.rotation.set(0, 0, 0);
    p.playerMesh.visible = true;
    p.playerMesh.material.color.set(p.mainColor);
    p.playerMesh.name = "player" + (p.gamepadIndex !== null ? p.gamepadIndex : "");
    p.velocity.set(0, 0, 0);
    p.lives = 3;
    p.score = 0;
    p.livesGranted = 0;
    p.invulnerableTimePassed = 0;
    p.warpDelay = 0.9; // can't be >= 1

    scoreEl.style.display = "flex";
    livesEl.style.display = "flex";
    const dc = "#" + p.mainColor.getHexString();
    livesEl.style.color = dc;
    scoreEl.style.color = dc;

    // Lights from a previous game belong to a discarded pool; a new one is borrowed when thrust starts
    p.thrustLight = null;
    p.thrustLightLife = 0;
    if (scene !== undefined)
        scene.add(p.playerMesh);
    updateScoreDisplay();
    updateLivesDisplay();
}

/**
 * Sets whether a player's mesh is visible, blinking while invulnerable or warping.
 * @param {Player} p - The player.
 */
function updatePlayerVisibility(p) {
    let visible = true;
    if (p.isInvulnerable)
        visible = Math.floor(p.invulnerableTimePassed / blinkDuration) % 2 === 0;
    if (p.warpDelay < 1)
        visible = visible && Math.floor(p.warpDelay / blinkDuration) % 2 === 0;
    p.playerMesh.visible = visible;
}

/**
 * Applies one frame of control input to a player and moves the ship.
 * Movement constants were tuned per frame at 60 fps, so they are scaled by `delta * 60`.
 * @param {Player} p - The player to move.
 * @param {number} delta - The time elapsed since the last frame, in seconds.
 * @param {{rotate: number, thrust: number, brake: number, fire: boolean, warp: boolean}} input -
 *        rotate: -1..1 (positive turns counter-clockwise), thrust: 0..1, brake: 0..1.
 */
function applyPlayerInput(p, delta, input) {
    const step = delta * 60;
    const mesh = p.playerMesh;

    if (input.rotate)
        mesh.rotation.z += input.rotate * p.rotationSpeed * step;

    if (input.thrust > 0) {
        p.velocity.x -= input.thrust * p.acceleration * Math.sin(mesh.rotation.z) * step;
        p.velocity.y += input.thrust * p.acceleration * Math.cos(mesh.rotation.z) * step;
        createThrustTrail(p);
    }
    if (input.brake > 0)
        p.velocity.multiplyScalar(Math.pow(1 - input.brake * 0.05, step));

    if (input.fire)
        shoot(p);
    if (input.warp && p.warpDelay >= 1 /* cooldown time */)
        warpPlayer(p);

    p.velocity.clampLength(0, maxSpeed);
    mesh.position.addScaledVector(p.velocity, step);
    wrapPosition(mesh);

    p.warpDelay += delta;
    if (p.isInvulnerable)
        p.invulnerableTimePassed += delta;
    updatePlayerVisibility(p);
}

/**
 * Handle gamepad input.
 * @param {number} delta - The time elapsed since the last frame.
 */
function handleGamepadInput(delta) {
    const pads = navigator.getGamepads();
    players.forEach((p) => {
        const gamepad = pads[p.gamepadIndex];
        if (!gamepad) return;

        const btn = (i) => !!(gamepad.buttons[i] && gamepad.buttons[i].pressed);
        const isFireButtonPressed = btn(0);
        const isMenuButtonPressed = btn(9); // use `start` key

        if (startScreen || endScreen) {
            const elapsedTime = p.shotClock.getElapsedTime();
            if (p.ready && elapsedTime > 1 && isFireButtonPressed) {
                if (startScreen) {
                    startGame();
                } else {
                    restartGame();
                }
            } else if (!p.ready && isMenuButtonPressed && elapsedTime > 1) {
                playSound(readySound);
                p.ready = true;
                p.shotClock.start();
                const status = document.getElementById("player" + p.gamepadIndex);
                status.innerText = "Player " + (p.gamepadIndex + 1) + " Ready";
                status.style.color = "green";
            }
            return;
        }

        if (!p.ready && isMenuButtonPressed) { // joining a game in progress
            p.ready = true;
            playSound(readySound);
            setupPlayer(p);
        }
        if (!p.ready) return;

        const axisX = gamepad.axes[0] || 0; // Left stick horizontal
        const axisY = gamepad.axes[1] || 0; // Left stick vertical

        let rotate = (btn(14) ? 1 : 0) - (btn(15) ? 1 : 0);
        if (Math.abs(axisX) > 0.1)
            rotate -= axisX;

        const warpPressed = btn(1);
        const warp = warpPressed && !p.warpHeld; // only on the press, not while held
        p.warpHeld = warpPressed;

        applyPlayerInput(p, delta, {
            rotate: rotate,
            thrust: btn(12) ? 1 : (axisY < -0.1 ? -axisY : 0),
            brake: Math.max(btn(13) ? 1 : 0, axisY > 0.1 ? axisY : 0),
            fire: isFireButtonPressed,
            warp: warp
        });
    });
}

/**
 * Update the keyboard player's actions based on input.
 * @param {number} delta - The time elapsed since the last frame.
 */
function updateKBPlayer(delta) {
    if (startScreen || endScreen) {
        if (player.ready && player.shotClock.getElapsedTime() > 1 && keysPressed[' ']) {
            if (startScreen) {
                startGame();
            } else {
                restartGame();
            }
            return;
        }
    }
    if (keysPressed['Enter'] && !player.ready) {
        keysPressed['Enter'] = false;
        playSound(readySound);
        player.ready = true;
        player.shotClock.start();
        document.getElementById("player").innerText = "KB Player Ready";
        document.getElementById("player").style.color = "green";
        setupPlayer(player);
    }
    if (startScreen || endScreen || !player.ready)
        return;

    if (keysPressed['f'] && debugMode)
        freezeAsteroids();

    applyPlayerInput(player, delta, {
        rotate: (keysPressed['ArrowLeft'] ? 1 : 0) - (keysPressed['ArrowRight'] ? 1 : 0),
        thrust: keysPressed['ArrowUp'] ? 1 : 0,
        brake: keysPressed['ArrowDown'] ? 1 : 0,
        fire: !!keysPressed[' '],
        warp: !!keysPressed['Control']
    });

    if (debugMode) {
        document.getElementById('dbgMisc').innerText =
            `visible: ${player.playerMesh.visible} | isInvulnerable: ${player.isInvulnerable}`;
    }
}
