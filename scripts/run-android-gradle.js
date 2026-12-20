'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const tasks = process.argv.slice(2);
if (!tasks.length || tasks.some(task => !/^[A-Za-z0-9:_-]+$/.test(task))) {
    console.error('Indica tareas Gradle válidas, por ejemplo: bundleRelease.');
    process.exit(1);
}

const androidDirectory = path.join(__dirname, '..', 'android');
const wrapper = path.join(
    androidDirectory,
    process.platform === 'win32' ? 'gradlew.bat' : 'gradlew'
);
const command = process.platform === 'win32' ? '.\\gradlew.bat' : wrapper;
const result = spawnSync(command, tasks, {
    cwd: androidDirectory,
    stdio: 'inherit',
    shell: process.platform === 'win32'
});

if (result.error) {
    console.error(`No se pudo ejecutar el wrapper Gradle de Android: ${result.error.message}`);
    process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
