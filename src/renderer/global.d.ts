import type { FitlmApi } from '../shared/ipc';

declare global {
  interface Window {
    fitlm: FitlmApi;
  }
}
