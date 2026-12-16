import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// 云宝定制（#71+Image#160）：笔记独立窗口也挂完整 App（强制笔记视图+闸副作用，
// 陪写全链一致），角色判定在 services/windowMode.ts。
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
