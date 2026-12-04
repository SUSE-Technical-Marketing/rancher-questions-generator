import { createApp } from 'vue';
import '@fontsource/suse/300.css';
import '@fontsource/suse/400.css';
import '@fontsource/suse/500.css';
import '@fontsource/suse/600.css';
import { PLATFORM, QuestionsApp } from '@rqg/app';
import './main.css';
import { httpPlatform } from './httpPlatform';

createApp(QuestionsApp).provide(PLATFORM, httpPlatform).mount('#app');
