import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';

let secureStorageInitialization;

function initializeSecureStorage() {
    if (!secureStorageInitialization) {
        secureStorageInitialization = SecureStorage.setKeyPrefix('senda-mtb')
            .catch(error => {
                secureStorageInitialization = null;
                throw error;
            });
    }
    return secureStorageInitialization;
}

export function isNativePlatform() {
    return Capacitor.isNativePlatform();
}

export async function getSecureItem(key) {
    await initializeSecureStorage();
    return SecureStorage.getItem(key);
}

export async function setSecureItem(key, value) {
    await initializeSecureStorage();
    return SecureStorage.setItem(key, value);
}

export async function removeSecureItem(key) {
    await initializeSecureStorage();
    return SecureStorage.removeItem(key);
}

export function addBackButtonListener(listener) {
    return App.addListener('backButton', listener);
}

export function addAppUrlOpenListener(listener) {
    return App.addListener('appUrlOpen', listener);
}

export function exitApp() {
    return App.exitApp();
}

export function getAppInfo() {
    return App.getInfo();
}

export async function shareFile(name, text) {
    try {
        await Filesystem.mkdir({ path: 'share', directory: Directory.Cache, recursive: true });
    } catch (error) {
        if (error?.code !== 'OS-PLUG-FILE-0010') throw error;
    }
    const file = await Filesystem.writeFile({
        path: `share/${name}`,
        data: text,
        directory: Directory.Cache,
        encoding: Encoding.UTF8
    });
    await Share.share({ title: name, files: [file.uri], dialogTitle: 'Guardar o compartir' });
}
