import type { Dict } from '../../lib/i18n.svelte';
import chat from './chat';
import composer from './composer';
import settings from './settings';
import skills from './skills';

const es: Dict = { ...settings, ...composer, ...chat, ...skills };
export default es;
