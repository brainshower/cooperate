// The Content-Security-Policy the default session adds to the app's own pages
// (file:// in production, the dev server in development). Extracted so it can
// be tested (Video Support T-U-015).
//
// The media scheme (MEDIA_SCHEME) is the media streaming protocol (REQ-002): media-src lets
// <video>/<audio> load it, connect-src lets the hidden frame-capture element's
// fetches through, and blob: in img-src shows captured frame previews.
import { MEDIA_SCHEME } from '../shared/media/mediaTypes'

export function buildAppCsp(options: { devServer?: boolean } = {}): string {
  return [
    "default-src 'self'",
    `script-src 'self'${options.devServer ? " 'unsafe-inline' 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: file:",
    `media-src 'self' ${MEDIA_SCHEME}:`,
    `connect-src 'self' https: ws: wss: sentry-ipc: ${MEDIA_SCHEME}:`,
    "font-src 'self' data:",
    "base-uri 'self'",
  ].join('; ')
}
