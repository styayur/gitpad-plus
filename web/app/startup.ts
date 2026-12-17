// SPDX-License-Identifier: AGPL-3.0-only
/** Native-only startup mark sent after the first editor accepts input. */
export function markEditorReady() {
  window.HybridWebView?.SendRawMessage(JSON.stringify({protocolVersion:1,requestId:crypto.randomUUID(),method:'app.editorReady',params:{}}));
}
