#pragma once
#include "control.h"
#include "render.h"
#include "measure.h"

/* OpenOSC-inspired 320x240 layout:
 *   Top status bar   : y =   0.. 20  (21 px)
 *   Graticule frame  : y =  21..198  (178 px, border at y=21 & y=198)
 *   Active plot area : x =  10..309, y = 22..197 (300 x 176 = 10x8 div @ 30x22 px/div)
 *   Bottom dock      : y = 199..239  (41 px: Row 1 meas/CH1 cards, Row 2 control softkeys)
 *
 * Keeping PLOT_W = 300 preserves units.c's 10-div math and control.h's PLOT_COLS = 300.
 */
#define PLOT_X 10
#define PLOT_Y 22
#define PLOT_W 300
#define PLOT_H 176

/* Set to 0 for flat solid yellow trace without phosphor halo. */
#define UI_PHOSPHOR_ENVELOPE 1

/* OpenOSC-inspired dark slate palette (RGB565), tuned for the physical ST7789 backlight. */
#define UI_C_BG         RGB565(0x04, 0x07, 0x0E)  /* #04070E deep charcoal-slate canvas */
#define UI_C_DOCK       RGB565(0x08, 0x0E, 0x1A)  /* #080E1A bottom dock rail */
#define UI_C_PANEL      RGB565(0x0B, 0x12, 0x20)  /* #0B1220 top bar & card surface */
#define UI_C_PANEL_HI   RGB565(0x18, 0x24, 0x36)  /* #182436 hover / selected modal row */
#define UI_C_GRID       RGB565(0x22, 0x31, 0x45)  /* #223145 dotted graticule & borders */
#define UI_C_GRID_MID   RGB565(0x3B, 0x4F, 0x68)  /* #3B4F68 center crosshair & ticks */
#define UI_C_TEXT       RGB565(0xE2, 0xE8, 0xF0)  /* #E2E8F0 primary off-white text */
#define UI_C_MUTED      RGB565(0x94, 0xA3, 0xB8)  /* #94A3B8 secondary labels */
#define UI_C_DIM        RGB565(0x64, 0x74, 0x8B)  /* #64748B disabled / "---" / GEN off */
#define UI_C_CH1        RGB565(0xFA, 0xCC, 0x15)  /* #FACC15 vibrant yellow CH1 trace */
#define UI_C_CH1_MID    RGB565(0x9E, 0x80, 0x10)  /* #9E8010 min-max envelope core */
#define UI_C_CH1_GLOW   RGB565(0x4A, 0x3E, 0x14)  /* #4A3E14 subtle phosphor halo */
#define UI_C_CYAN       RGB565(0x38, 0xBD, 0xF8)  /* #38BDF8 trigger level / rate / USB */
#define UI_C_MAGENTA    RGB565(0xF4, 0x72, 0xB6)  /* #F472B6 trigger X caret & Δt cursor */
#define UI_C_GREEN      RGB565(0x22, 0xC5, 0x5E)  /* #22C55E RUN pill / battery OK */
#define UI_C_RED        RGB565(0xEF, 0x44, 0x44)  /* #EF4444 STOP pill / uncal / low batt */
#define UI_C_ORANGE     RGB565(0xFB, 0x92, 0x3C)  /* #FB923C GEN ON pill & mode accent */

void ui_draw_static(void);                 /* clear screen + chrome + empty grid */
void ui_draw_trace(const span_t *sp);      /* PLOT_W columns (with optional phosphor halo) */
void ui_draw_markers(const scope_state_t *s);
void ui_draw_bars(const scope_state_t *s, int uncal);
void ui_draw_meas(const scope_state_t *s, const meas_t *m);
void ui_draw_menu(const scope_state_t *s);
void ui_draw_batt(int pct);
void ui_toast(const char *msg);            /* pill overlay in top status bar */
void ui_toast_clear(void);
void ui_draw_gen(const scope_state_t *s, uint32_t actual_mhz);
void ui_draw_gen_marker(int on);           /* top bar GEN pill */
void ui_draw_usb(int state);               /* top bar USB pill: 0=off, 1=streaming, 2=connected */
void ui_draw_logger(uint32_t rate_hz, uint32_t sent, uint32_t dropped, float vmin, float vmax, float vmean,
                    float vdiv_v);
void ui_persist_set(uint8_t mode);         /* PERSIST_OFF / _500MS / _1S / _INF */
void ui_persist_clear(void);
void ui_persist_tick(uint32_t now_ms);     /* decay 2-bit persistence bitmap */

/* Dependency-free drawing helpers exported for reuse / host sim tests. */
void ui_fill_round_rect(int x, int y, int w, int h, int r, uint16_t fill, uint16_t border);
void ui_fill_pill(int x, int y, int w, int h, uint16_t fill, uint16_t border);
void ui_draw_dotted_hline(int x0, int x1, int y, int step, uint16_t fg, uint16_t bg);
void ui_draw_dotted_vline(int x, int y0, int y1, int step, uint16_t fg, uint16_t bg);
int  ui_text5x7(int x, int y, const char *s, uint16_t fg, uint16_t bg, int transparent);
int  ui_text_scaled12x16(int x, int y, const char *s, uint16_t fg, uint16_t bg);
