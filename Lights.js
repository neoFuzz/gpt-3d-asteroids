/**
 * A fixed set of point lights created up front and added to the scene once.
 *
 * three.js compiles shaders for the number of lights in the scene, so adding or removing a light while the game
 * runs forces material programs to be rebuilt. The pool keeps the light count constant: idle lights sit at
 * intensity 0 and effects borrow one with acquire() and give it back with release().
 */
class LightPool {
    /**
     * @param {THREE.Scene} scene - The scene the lights are added to.
     * @param {number} size - How many lights to create.
     */
    constructor(scene, size) {
        this.free = [];
        for (let i = 0; i < size; i++) {
            const light = new THREE.PointLight(0xffffff, 0, 0);
            light.userData.inUse = false;
            scene.add(light);
            this.free.push(light);
        }
    }

    /**
     * Borrows a light.
     * @param {THREE.ColorRepresentation} color - Light colour.
     * @param {number} intensity - Light intensity.
     * @param {number} distance - Distance at which the light fades out.
     * @param {THREE.Vector3} [position] - Where to put the light.
     * @returns {THREE.PointLight|null} - The light, or null when every light is in use.
     */
    acquire(color, intensity, distance, position) {
        const light = this.free.pop();
        if (!light) return null;
        light.userData.inUse = true;
        light.color.set(color);
        light.intensity = intensity;
        light.distance = distance;
        if (position) light.position.copy(position);
        return light;
    }

    /**
     * Gives a borrowed light back and switches it off. Ignores null and lights that are already free.
     * @param {THREE.PointLight|null} light - The light to return.
     */
    release(light) {
        if (!light || !light.userData.inUse) return;
        light.userData.inUse = false;
        light.intensity = 0;
        this.free.push(light);
    }
}
