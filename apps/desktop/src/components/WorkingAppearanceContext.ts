import { createContext } from 'react';
import { DEFAULT_WORKING_MASCOT } from '../services/themeApi';

/** Read-only projection of AppGate preferences, not another preference store. */
export const WorkingAppearanceContext = createContext(DEFAULT_WORKING_MASCOT);
