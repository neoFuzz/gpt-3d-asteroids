/**
 * Particle class representing an individual particle in the system.
 */
class Particle {
    /**
     * Creates an instance of a Particle.
     */
    constructor() {
        this.position = new THREE.Vector3();
        this.velocity = new THREE.Vector3();
        this.lifetime = 0;
        this.age = 0;
        this.color = new THREE.Color();
        this.size = 0;
        this.isActive = false;
        this.written = false; // true while non-default values are in the GPU buffers
        this.pushesAsteroids = false; // thrust particles nudge asteroids they pass through
    }

    /**
     * Initializes the particle with given parameters.
     * @param {THREE.Vector3} position - Initial position of the particle.
     * @param {THREE.Vector3} velocity - Initial velocity of the particle.
     * @param {number} lifetime - Lifetime of the particle.
     * @param {THREE.Color} color - Color of the particle.
     * @param {number} size - Size of the particle.
     * @param {boolean} [pushesAsteroids] - Whether the particle nudges asteroids it overlaps.
     */
    init(position, velocity, lifetime, color, size, pushesAsteroids = false) {
        this.position.copy(position);
        this.velocity.copy(velocity);
        this.lifetime = lifetime;
        this.age = 0;
        this.color.copy(color);
        this.size = size;
        this.pushesAsteroids = pushesAsteroids;
        this.isActive = true;
    }

    /**
     * Updates the particle's position and age.
     * @param {number} delta - Time delta for the update.
     */
    update(delta) {
        if (!this.isActive) return;
        this.position.addScaledVector(this.velocity, delta);
        this.age += delta;
        if (this.age >= this.lifetime) {
            this.isActive = false;
        }
    }

    /**
     * Checks if the particle is active (alive).
     * @returns {boolean} - True if the particle is active, false otherwise.
     */
    isAlive() {
        return this.isActive;
    }

    /**
     * Gets the alpha value (transparency) of the particle based on its age.
     * @returns {number} - The alpha value.
     */
    getAlpha() {
        return 1.0 - (this.age / this.lifetime);
    }
}

const vMin = -2, vMax = 2; // Controls particle speed
const particleVertexShader = `
    attribute float size;
    attribute vec3 customColor;
    attribute float alpha;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
        vColor = customColor;
        vAlpha = alpha;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * (300.0 / -mvPosition.z);
        gl_Position = projectionMatrix * mvPosition;
    }
`;

const particleFragmentShader = `
    uniform sampler2D pointTexture;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
        gl_FragColor = vec4(vColor, vAlpha);
        gl_FragColor = gl_FragColor * texture2D(pointTexture, gl_PointCoord);
    }
`;

const particleShaderMaterial = new THREE.ShaderMaterial({
    uniforms: {
        pointTexture: {value: new THREE.TextureLoader().load('images/point.png')}
    },
    vertexShader: particleVertexShader,
    fragmentShader: particleFragmentShader,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    transparent: true
});

const maxParticles = 1000;
const particles = new Array(maxParticles).fill().map(() => new Particle());
// Indexes of free slots; the lowest index is popped first so live particles stay packed near the start.
const freeSlots = [];
for (let i = maxParticles - 1; i >= 0; i--) freeSlots.push(i);

const particleGeometry = new THREE.BufferGeometry();
particleGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(maxParticles * 3), 3));
particleGeometry.setAttribute('customColor', new THREE.Float32BufferAttribute(new Float32Array(maxParticles * 3), 3));
particleGeometry.setAttribute('size', new THREE.Float32BufferAttribute(new Float32Array(maxParticles), 1));
particleGeometry.setAttribute('alpha', new THREE.Float32BufferAttribute(new Float32Array(maxParticles), 1));

// The pooled particles all live in this one Points object, which is added to every new scene.
const particleSystem = new THREE.Points(particleGeometry, particleShaderMaterial);
particleSystem.frustumCulled = false; // positions change every frame; the bounding sphere would go stale

// Shared scratch objects so spawning an explosion does not allocate per particle.
const tmpParticleColor = new THREE.Color();
const tmpParticleVelocity = new THREE.Vector3();

/**
 * Deactivates every pooled particle (used when a new game starts).
 */
function resetParticles() {
    particles.forEach(p => {
        p.isActive = false;
    });
    freeSlots.length = 0;
    for (let i = maxParticles - 1; i >= 0; i--) freeSlots.push(i);
}

/**
 * Updates the pooled particles and uploads only the part of the GPU buffers that changed.
 * @param {number} delta - Time delta for the update.
 */
function updateParticles(delta) {
    const positionAttr = particleGeometry.attributes.position;
    const colorAttr = particleGeometry.attributes.customColor;
    const sizeAttr = particleGeometry.attributes.size;
    const alphaAttr = particleGeometry.attributes.alpha;
    const positions = positionAttr.array;
    const colors = colorAttr.array;
    const sizes = sizeAttr.array;
    const alphas = alphaAttr.array;

    let maxActive = -1;  // highest live slot: only slots up to here are drawn
    let maxTouched = -1; // highest slot written or cleared this frame: only slots up to here are uploaded

    for (let i = 0; i < maxParticles; i++) {
        const particle = particles[i];

        if (particle.isActive) {
            particle.update(delta);
            if (!particle.isActive) freeSlots.push(i);
        }

        if (particle.isActive) {
            positions[i * 3] = particle.position.x;
            positions[i * 3 + 1] = particle.position.y;
            positions[i * 3 + 2] = particle.position.z;

            colors[i * 3] = particle.color.r;
            colors[i * 3 + 1] = particle.color.g;
            colors[i * 3 + 2] = particle.color.b;

            sizes[i] = particle.size;
            alphas[i] = particle.getAlpha();
            particle.written = true;
            maxActive = maxTouched = i;

            if (particle.pushesAsteroids)
                checkParticleAsteroidCollisions(particle, delta);
        } else if (particle.written) {
            // The particle just died: clear its slot once rather than every frame.
            positions[i * 3] = positions[i * 3 + 1] = positions[i * 3 + 2] = 0;
            colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = 0;
            sizes[i] = 0;
            alphas[i] = 0;
            particle.written = false;
            maxTouched = i;
        }
    }

    particleGeometry.setDrawRange(0, maxActive + 1);
    if (maxTouched >= 0) {
        [positionAttr, colorAttr, sizeAttr, alphaAttr].forEach(attr => {
            attr.updateRange.offset = 0;
            attr.updateRange.count = (maxTouched + 1) * attr.itemSize;
            attr.needsUpdate = true;
        });
    }
}

/**
 * Creates and initializes a new particle in a free pooled slot.
 * If the pool is full the particle is dropped.
 * @param {THREE.Vector3} position - Initial position of the particle.
 * @param {THREE.Vector3} velocity - Initial velocity of the particle.
 * @param {number} lifetime - Lifetime of the particle.
 * @param {THREE.Color} color - Color of the particle.
 * @param {number} size - Size of the particle.
 * @param {boolean} [pushesAsteroids] - Whether the particle nudges asteroids it overlaps.
 */
function createParticle(position, velocity, lifetime, color, size, pushesAsteroids = false) {
    if (freeSlots.length === 0) return;
    particles[freeSlots.pop()].init(position, velocity, lifetime, color, size, pushesAsteroids);
}
/**
 * Sets a colour to a random bright hue.
 * @param {THREE.Color} target - The colour to modify.
 * @returns {THREE.Color} - The same colour, for chaining.
 */
function setRandomBrightColor(target) {
    // Full saturation at 50% lightness gives bright colours that are not white
    return target.setHSL(Math.random(), 1, 0.5);
}

/**
 * Sets a colour to a random bright red or orange for explosions.
 * @param {THREE.Color} target - The colour to modify.
 * @returns {THREE.Color} - The same colour, for chaining.
 */
function setExplosionColor(target) {
    const red = Math.random() * 200 + 150; // 150 to 350 (values above 255 clamp to full red)
    const green = Math.random() * 120;     // 0 to 120
    return target.setRGB(Math.min(red, 255) / 255, green / 255, 0);
}

/**
 * Creates multiple new particles at a given position with specified size and mode.
 * @param {THREE.Vector3} position - Position where particles will be created.
 * @param {number} size - Size scale for the particles.
 * @param {boolean} partyMode - Whether to use random bright colours (party mode) or explosion colors.
 */
function createNewParticles(position, size, partyMode) {
    for (let i = 0; i < (40 * size); i++) {
        const randomX = Math.random() * ((vMax * size) - (vMin * size)) + (vMin * size);
        const randomY = Math.random() * ((vMax * size) - (vMin * size)) + (vMin * size);

        tmpParticleVelocity.set(randomX, randomY, 0.5);
        const color = partyMode ? setRandomBrightColor(tmpParticleColor) : setExplosionColor(tmpParticleColor);
        createParticle(position, tmpParticleVelocity, (partyMode ? 2 : 0.8), color, Math.random() * 5 + 0.1);
    }
}
