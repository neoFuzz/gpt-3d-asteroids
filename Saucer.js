// Shared resources, created once and reused by every saucer and saucer bullet.
const saucerBulletGeometry = new THREE.SphereGeometry(0.1, 8, 8);
const saucerBulletMaterial = new THREE.MeshBasicMaterial({color: 0xffff00});

// Seconds left before the pending saucer appears, or null when none is pending.
let saucerSpawn = null;

class Saucer {
    /** The loaded saucer model, shared by every saucer instance. */
    static modelTemplate = null;

    /**
     * @param {THREE.Scene} scene - The scene to add the saucer to.
     * @param {Player} target - The player the saucer shoots at.
     * @param {string} modelPath - Path of the OBJ model.
     */
    constructor(scene, target, modelPath) {
        this.scene = scene;
        this.player = target;
        this.position = this.getRandomEdgePosition();
        this.velocity = new THREE.Vector3((this.position.x > 0 ? -1 : 1), 0.01, 0); // Initial velocity
        this.modelPath = modelPath;
        this.model = null;
        this.shootInterval = 2000; // Shoot every 2 seconds
        this.lastShootTime = 0;
        this.bullets = [];
        this.alive = true;
        this.disposed = false;
        this.lightPool = lightPool; // the pool this saucer's light came from
        this.light = lightPool.acquire(0xff00ff, 2, 10, this.position); // null if every light is in use

        this.loadModel();
    }

    getRandomEdgePosition() {
        const edge = Math.floor(Math.random() * 4); // 0: top, 1: right, 2: bottom, 3: left
        const x = (edge === 1) ? 9 : (edge === 3) ? -9 : Math.random() * 18 - 9;
        const y = (edge === 0) ? 8 : (edge === 2) ? -8 : Math.random() * 16 - 8;
        return new THREE.Vector3(x, y, 0);
    }

    loadModel() {
        if (Saucer.modelTemplate) {
            this.attachModel(Saucer.modelTemplate.clone());
            return;
        }
        new THREE.OBJLoader().load(this.modelPath, (object) => {
            Saucer.modelTemplate = object;
            this.attachModel(object.clone());
        }, undefined, (err) => console.error("Could not load saucer model", err));
    }

    attachModel(object) {
        if (this.disposed) return; // the game was reset while the model was loading
        this.model = object;
        this.model.position.copy(this.position);
        this.model.scale.set(0.15, 0.15, 0.15);
        this.scene.add(this.model);
    }

    /**
     * Removes the saucer, its light and its bullets from the scene.
     */
    dispose() {
        this.disposed = true;
        this.bullets.forEach(bullet => this.scene.remove(bullet.model));
        this.bullets = [];
        if (this.model) this.scene.remove(this.model);
        this.lightPool.release(this.light);
        this.light = null;
        if (saucer === this) saucer = null;
    }

    update(delta, currentTime) {
        if (this.disposed || !this.model) {
            return; // Ensure the model is loaded
        }

        // Remove saucer from scene when it goes off-screen
        const offScreen = this.position.x > 12 || this.position.x < -12 ||
            this.position.y > 12 || this.position.y < -12;

        if (offScreen || !this.alive) {
            if (!this.alive) {
                createNewParticles(this.position, 3, partyMode);
                playSound(explosionSound);
            }
            console.log(this.alive ? "saucer de-spawned!" : "saucer destroyed!");
            this.dispose();
            return;
        }

        this.bullets.slice().forEach(bullet => bullet.update(delta));

        // check if player bullet impact
        this.checkPlayerBulletCollisions();
        if (!this.alive) return; // handled on the next frame by the branch above

        // Move in a zig-zag pattern
        this.position.x += this.velocity.x * delta;
        this.position.y += Math.sin(currentTime / 1000) * 0.05 * delta * 60; // Adjust for zig-zag pattern
        this.model.position.copy(this.position);
        this.model.rotation.y += 2 * delta;
        if (this.light) this.light.position.set(this.position.x, this.position.y + 0.5, 0);

        // Shoot at the player
        if (currentTime - this.lastShootTime > this.shootInterval && this.bullets.length < 2) {
            this.shoot();
            this.lastShootTime = currentTime;
        }
    }

    shoot() {
        if (!this.player || !this.player.ready)
            this.player = pickRandomPlayer();

        const direction = new THREE.Vector3().subVectors(this.player.playerMesh.position, this.position).normalize();
        // Add some inaccuracy based on the level
        const maxInaccuracy = 1; // Maximum inaccuracy at level 1
        const minInaccuracy = 0; // Minimum inaccuracy at level 10
        const inaccuracy = Math.max(maxInaccuracy - (level - 1) * (maxInaccuracy / 9), minInaccuracy);
        direction.x += (Math.random() - 0.5) * inaccuracy;
        direction.y += (Math.random() - 0.5) * inaccuracy;

        // Create a new projectile
        const projectile = new Projectile(this.scene, this.position.clone(), direction, this);
        this.bullets.push(projectile);
        this.scene.add(projectile.model);
        playSound(shootingSound);
    }

    removeBullet(projectile) {
        this.scene.remove(projectile.model);
        this.bullets = this.bullets.filter(bullet => bullet !== projectile);
    }

    /**
     * Destroys the saucer and awards the points to a player.
     * @param {Player} owner - The player who shot it.
     */
    explode(owner) {
        this.alive = false;
        updateScore(4, owner); // 4 is the saucer's key in scoreMapping
    }

    checkPlayerBulletCollisions() {
        const saucerRadius = 0.8;
        for (const owner of getAllPlayers()) {
            owner.bullets = owner.bullets.filter((bullet) => {
                if (this.alive && bullet.mesh.position.distanceToSquared(this.position) < saucerRadius * saucerRadius) {
                    this.explode(owner);
                    removeBullet(bullet);
                    return false;
                }
                return true;
            });
        }
    }

    /**
     * Schedules a saucer to appear after a random delay.
     * Does nothing if a saucer is already pending or on screen.
     * @param {THREE.Scene} s - The scene to spawn into.
     * @param {Player} target - The player to shoot at.
     * @param {string} modelPath - Path of the OBJ model.
     */
    static spawnRandomly(s, target, modelPath) {
        if (saucer || saucerSpawn) return;
        const spawnTime = Math.random() * (10 - 5) + 5; // Random time between 5 and 10 seconds
        console.log(`Spawning saucer in ${spawnTime} seconds`);
        saucerSpawn = {timeLeft: spawnTime, scene: s, target: target, modelPath: modelPath};
    }

    /**
     * Counts down a pending spawn using game time, so it pauses with the game loop.
     * @param {number} delta - The time elapsed since the last frame, in seconds.
     */
    static updateSpawner(delta) {
        if (!saucerSpawn) return;
        saucerSpawn.timeLeft -= delta;
        if (saucerSpawn.timeLeft > 0) return;
        const s = saucerSpawn;
        saucerSpawn = null;
        saucer = new Saucer(s.scene, s.target, s.modelPath);
        console.log(`Saucer spawned! pos: x=${saucer.position.x} y=${saucer.position.y}`);
    }

    /**
     * Cancels any pending spawn and removes the current saucer (used when a new game starts).
     */
    static reset() {
        saucerSpawn = null;
        if (saucer) saucer.dispose();
        saucer = null;
    }
}

class Projectile {
    /**
     * @param {THREE.Scene} scene - The scene the projectile lives in.
     * @param {THREE.Vector3} position - Start position.
     * @param {THREE.Vector3} direction - Direction of travel.
     * @param {Saucer} owner - The saucer that fired it.
     */
    constructor(scene, position, direction, owner) {
        this.scene = scene;
        this.position = position;
        this.direction = direction;
        this.owner = owner;
        this.model = this.createModel();
        this.life = 2;
    }

    createModel() {
        const mesh = new THREE.Mesh(saucerBulletGeometry, saucerBulletMaterial);
        mesh.position.copy(this.position);
        return mesh;
    }

    update(delta) {
        this.life -= delta;

        if (this.life <= 0) {
            this.owner.removeBullet(this);
            return;
        }
        this.position.addScaledVector(this.direction, delta * 10);
        this.model.position.copy(this.position);

        // check collision with players
        for (const p of getAllPlayers()) {
            if (this.checkBulletCollision(p)) break;
        }
    }

    /**
     * Checks whether this bullet hits a player and, if so, damages them.
     * @param {Player} p - The player to test.
     * @returns {boolean} - True if the bullet hit and was removed.
     */
    checkBulletCollision(p) {
        if (p.playerMesh === undefined || !p.ready || p.isInvulnerable) return false;
        if (p.playerMesh.geometry.boundingSphere === null) return false;
        const playerRadius = p.playerMesh.geometry.boundingSphere.radius || 0;
        const bulletRadius = 0.5;

        const reach = bulletRadius + playerRadius;
        if (p.playerMesh.position.distanceToSquared(this.position) < reach * reach) {
            this.owner.removeBullet(this);
            if (damagePlayer(p))
                playSound(explosionSound);
            return true;
        }
        return false;
    }
}
