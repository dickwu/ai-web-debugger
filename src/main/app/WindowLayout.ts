/**
 * WindowLayout — manages WebContentsView bounds for the two-view layout.
 *
 * Layout (spec §9.1):
 *   ┌─────────────────────────────────────────────────────┐
 *   │ Toolbar (full width, rendered by React in UI view)  │ TOOLBAR_HEIGHT px
 *   ├───────────────────────────────┬─────────────────────┤
 *   │ Target Web Page (left)        │ Right Panel (UI)    │
 *   │  x: 0                         │  x: w - PANEL_WIDTH │
 *   │  y: TOOLBAR_HEIGHT            │  y: 0               │
 *   │  w: win.w - PANEL_WIDTH       │  w: PANEL_WIDTH     │
 *   │  h: win.h - TOOLBAR_HEIGHT    │  h: win.h           │
 *   └───────────────────────────────┴─────────────────────┘
 *
 * The UI view (right column + toolbar) spans the full window height and the
 * full window width, but its React layout leaves the lower-left rectangle
 * transparent (background: transparent / #00000000) so the target view shows
 * through.  The target WebContentsView is positioned in that lower-left slot.
 *
 * Spec §3.1 architecture — option A: single BaseWindow + multiple Views.
 */

import type { BaseWindow, WebContentsView } from 'electron';
import { PANEL_WIDTH, TOOLBAR_HEIGHT, STATUS_BAR_HEIGHT } from '@shared/constants.js';
import { logger } from '../logging/logger.js';

export class WindowLayout {
  private uiView: WebContentsView | null = null;
  private targetView: WebContentsView | null = null;

  constructor(private readonly win: BaseWindow) {
    // Recompute bounds whenever the window is resized.
    this.win.on('resize', () => {
      this.applyBounds();
    });
  }

  /**
   * Set the views managed by this layout.  Call once from AppController after
   * both WebContentsViews are created and added to win.contentView.
   */
  setViews(uiView: WebContentsView, targetView: WebContentsView): void {
    this.uiView = uiView;
    this.targetView = targetView;
    this.applyBounds();
  }

  /** Recompute and apply bounds for both views. */
  applyBounds(): void {
    if (!this.uiView || !this.targetView) return;

    const [winWidth, winHeight] = this.win.getContentSize();
    const w = Math.max(winWidth, PANEL_WIDTH + 1); // guard against degenerate resize
    const h = Math.max(winHeight, TOOLBAR_HEIGHT + 1);

    const targetWidth = Math.max(w - PANEL_WIDTH, 1);
    const targetHeight = Math.max(h - TOOLBAR_HEIGHT - STATUS_BAR_HEIGHT, 1);

    // UI view: full window — React reserves lower-left as transparent.
    this.uiView.setBounds({ x: 0, y: 0, width: w, height: h });

    // Target view: lower-left rectangle.
    this.targetView.setBounds({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width: targetWidth,
      height: targetHeight,
    });

    logger.info('layout_applied', {
      winWidth: w,
      winHeight: h,
      targetWidth,
      targetHeight,
      panelWidth: PANEL_WIDTH,
      toolbarHeight: TOOLBAR_HEIGHT,
    });
  }
}
