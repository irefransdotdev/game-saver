import { contextBridge, ipcRenderer } from 'electron';
import type { Saver } from '../shared/api.ts' with { 'resolution-mode': 'import' };

const CHANNELS = ['changed', 'progress', 'auto-backup', 'update', 'go', 'saves-missing', 'overlay'];

const saver: Saver = {
  async call(name, ...args) {
    const { value, error } = await ipcRenderer.invoke('call', name, args);
    if (error) throw new Error(error);
    return value;
  },
  on(channel, fn) {
    if (CHANNELS.includes(channel)) ipcRenderer.on(channel, (_event, data) => fn(data));
  },
};

contextBridge.exposeInMainWorld('saver', saver);
