/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
declare module '*.css';
// Vite가 이미지 import를 번들 URL 문자열로 바꾼다
declare module '*.png' {
  const url: string;
  export default url;
}
