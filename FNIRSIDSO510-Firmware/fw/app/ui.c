/* OpenOSC-inspired single-channel 320x240 UI for FNIRSIDSO510-Firmware.
 * Zero dynamic allocation, zero framebuffer RAM: streams pixels straight to the ST7789 via lcd.h.
 *
 * Compatible with fw/app/main.c and sim/screens.c (drop-in replacement for fw/app/ui.c + ui.h).
 */
#include "ui.h"
#include "lcd.h"
#include "fmt.h"
#include "units.h"
#include "gen.h"
#include "font8x8.h"

/* ---- Geometry constants ------------------------------------------------- */
#define TOP_BAR_H      20   /* y = 0..19 fill, y = 20 hairline */
#define FRAME_Y0       21   /* top border of graticule zone */
#define FRAME_Y1      198   /* bottom border of graticule zone */
#define DOCK_Y        199   /* 1 px divider between plot and bottom dock */
#define ROW1_Y        200   /* CH1 + 3 measurement cards: y = 200..218 (19 px) */
#define ROW1_H         19
#define ROW2_Y        220   /* 4 contextual softkey buttons: y = 220..239 (20 px) */
#define ROW2_H         20

#define DIV_X          30   /* 10 horizontal divs * 30 px = 300 px */
#define DIV_Y          22   /*  8 vertical divs   * 22 px = 176 px */
#define SUB_X           6   /* 5 ticks per horizontal div */
#define SUB_Y           4   /* ~5 ticks per vertical div */

/* Toast region inside the top status bar (covers trigger + GEN + USB + !). */
#define TOAST_X       134
#define TOAST_W       144

/* Remembered USB state so redrawing bars keeps the USB pill visible. */
static uint8_t  g_last_usb_state;
static uint8_t  g_last_run = 1;
static int16_t  g_last_trig_pos = PLOT_W / 2;
static uint32_t g_last_tdiv_ns = 1000000u;
static uint8_t  g_dt_overlay_drawn;
static int16_t  g_dt_x0, g_dt_w;   /* int16_t: x0 can exceed 255 on right edge */
static int16_t  g_prev_tx = -1;
static uint8_t  g_menu_drawn;
static int8_t   g_prev_menu_item = -1;
static char     g_prev_menu_vals[MENU_ITEMS][16];
static uint8_t  g_gen_drawn;
static int8_t   g_prev_gen_item = -1;
static uint8_t  g_prev_gen_dim[GEN_ROWS];
static char     g_prev_gen_vals[GEN_ROWS][18];
static uint32_t g_prev_gen_mhz;
static uint8_t  g_prev_gen_dc;

/* 2-bit-per-pixel persistence cloud: 300 cols x 11 words (176 rows * 2 bits) = 13,200 B. */
#define PERSIST_WORDS ((PLOT_H + 15) / 16)
static uint32_t g_persist[PLOT_W][PERSIST_WORDS];
static uint8_t  g_persist_mode;
static uint32_t g_persist_next_ms;

static const uint16_t g_persist_col[4] = {
    0,
    RGB565(0x3D, 0x33, 0x0A),  /* age 1: dim fading ember */
    RGB565(0x78, 0x64, 0x0E),  /* age 2: mid warm amber */
    RGB565(0xB8, 0x9C, 0x10),  /* age 3: bright recent trail */
};

static inline uint8_t persist_get(int x, int y) {
    return (uint8_t)((g_persist[x][y >> 4] >> ((y & 15) << 1)) & 3u);
}

static inline void persist_stamp_span(int x, int y0, int y1) {
    if (y0 < 0) y0 = 0;
    if (y1 >= PLOT_H) y1 = PLOT_H - 1;
    for (int y = y0; y <= y1; y++) {
        g_persist[x][y >> 4] |= (3u << ((y & 15) << 1));
    }
}

static inline uint32_t decay_u32(uint32_t w) {
    uint32_t nz = ((w >> 1) | w) & 0x55555555u;
    return w - nz;   /* 3->2, 2->1, 1->0, 0->0 across all 16 pixels at once */
}

void ui_persist_clear(void) {
    for (int x = 0; x < PLOT_W; x++) {
        for (int w = 0; w < PERSIST_WORDS; w++) g_persist[x][w] = 0;
    }
}

void ui_persist_set(uint8_t mode) {
    if (mode >= PERSIST_NUM) mode = PERSIST_OFF;
    if (mode == g_persist_mode) return;
    g_persist_mode = mode;
    g_persist_next_ms = 0;
    ui_persist_clear();
}

void ui_persist_tick(uint32_t now_ms) {
    if (g_persist_mode != PERSIST_500MS && g_persist_mode != PERSIST_1S) return;
    uint32_t step = (g_persist_mode == PERSIST_500MS) ? 167u : 333u;
    if (g_persist_next_ms == 0) { g_persist_next_ms = now_ms + step; return; }
    if ((int32_t)(now_ms - g_persist_next_ms) < 0) return;
    g_persist_next_ms = now_ms + step;
    for (int x = 0; x < PLOT_W; x++) {
        for (int w = 0; w < PERSIST_WORDS; w++) {
            uint32_t v = g_persist[x][w];
            if (v) g_persist[x][w] = decay_u32(v);
        }
    }
}

static int str_eq(const char *a, const char *b) {
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}

static void str_copy_n(char *dst, const char *src, int n) {
    int i = 0;
    while (src[i] && i < n - 1) { dst[i] = src[i]; i++; }
    dst[i] = 0;
}

/* ---- Fast pixel helpers ------------------------------------------------- */
static inline void put_px(int x, int y, uint16_t c) {
    if ((unsigned)x >= LCD_W || (unsigned)y >= LCD_H) return;
    lcd_window((uint16_t)x, (uint16_t)y, (uint16_t)x, (uint16_t)y);
    lcd_push(c);
}

static void hspan(int x, int y, int w, uint16_t c) {
    if (w <= 0 || (unsigned)y >= LCD_H) return;
    if (x < 0) { w += x; x = 0; }
    if (x + w > LCD_W) w = LCD_W - x;
    if (w <= 0) return;
    lcd_window((uint16_t)x, (uint16_t)y, (uint16_t)(x + w - 1), (uint16_t)y);
    while (w--) lcd_push(c);
}

static void vspan(int x, int y, int h, uint16_t c) {
    if (h <= 0 || (unsigned)x >= LCD_W) return;
    if (y < 0) { h += y; y = 0; }
    if (y + h > LCD_H) h = LCD_H - y;
    if (h <= 0) return;
    lcd_window((uint16_t)x, (uint16_t)y, (uint16_t)x, (uint16_t)(y + h - 1));
    while (h--) lcd_push(c);
}

static void draw_rect_border(int x, int y, int w, int h, uint16_t c) {
    hspan(x, y, w, c);
    hspan(x, y + h - 1, w, c);
    vspan(x, y, h, c);
    vspan(x + w - 1, y, h, c);
}

/* Rounded rectangle with integer corner inset table (zero sqrt/float). */
static int corner_inset(int dy, int r) {
    /* dy = 0 is the outermost row, dy = r - 1 touches the straight edge. */
    if (r <= 1) return dy == 0 ? 1 : 0;
    if (r == 2) return dy == 0 ? 2 : (dy == 1 ? 1 : 0);
    /* r == 3 or 4: crisp circular profile */
    static const uint8_t ins3[3] = {2, 1, 0};
    static const uint8_t ins4[4] = {3, 1, 1, 0};
    if (r == 3) return ins3[dy];
    if (r == 4) return ins4[dy];
    int d = r - 1 - dy, sq = r * r - d * d, k = 0;
    while (k * k < sq) k++;
    return r - k;
}

void ui_fill_round_rect(int x, int y, int w, int h, int r, uint16_t fill, uint16_t border) {
    if (w <= 0 || h <= 0) return;
    if (r > h / 2) r = h / 2;
    if (r > w / 2) r = w / 2;
    int has_border = (border != fill);
    for (int row = 0; row < h; row++) {
        int dy = row < r ? row : (row >= h - r ? h - 1 - row : r);
        int ins = dy < r ? corner_inset(dy, r) : 0;
        int rx = x + ins, rw = w - 2 * ins;
        if (!has_border) {
            hspan(rx, y + row, rw, fill);
        } else if (row == 0 || row == h - 1) {
            hspan(rx, y + row, rw, border);
        } else {
            int prev_dy = row - 1 < r ? row - 1 : (row - 1 >= h - r ? h - row : r);
            int next_dy = row + 1 < r ? row + 1 : (row + 1 >= h - r ? h - 2 - row : r);
            int edge = (prev_dy < r ? corner_inset(prev_dy, r) : 0);
            int nedge = (next_dy < r ? corner_inset(next_dy, r) : 0);
            if (nedge > edge) edge = nedge;
            int bw = edge > ins ? edge - ins : 1;
            if (2 * bw >= rw) {
                hspan(rx, y + row, rw, border);
            } else {
                hspan(rx, y + row, bw, border);
                hspan(rx + bw, y + row, rw - 2 * bw, fill);
                hspan(rx + rw - bw, y + row, bw, border);
            }
        }
    }
}

void ui_fill_pill(int x, int y, int w, int h, uint16_t fill, uint16_t border) {
    ui_fill_round_rect(x, y, w, h, h >= 14 ? 4 : 3, fill, border);
}

void ui_draw_dotted_hline(int x0, int x1, int y, int step, uint16_t fg, uint16_t bg) {
    if (step < 1) step = 1;
    lcd_window((uint16_t)x0, (uint16_t)y, (uint16_t)x1, (uint16_t)y);
    for (int x = x0; x <= x1; x++) lcd_push(((x - x0) % step == 0) ? fg : bg);
}

void ui_draw_dotted_vline(int x, int y0, int y1, int step, uint16_t fg, uint16_t bg) {
    if (step < 1) step = 1;
    lcd_window((uint16_t)x, (uint16_t)y0, (uint16_t)x, (uint16_t)y1);
    for (int y = y0; y <= y1; y++) lcd_push(((y - y0) % step == 0) ? fg : bg);
}

/* ---- Compact 5x7 font (ASCII 32..122, preserving lowercase SI prefixes!) ----
 * Each glyph is 5 columns (LSB = top row, bit 6 = bottom row) -> ~455 B flash total.
 * Special codes: 0x01=Left(◄), 0x02=Right(►), 0x03=Up(▲), 0x04=Down(▼), 0x05=Delta(Δ), 0x06=mu(µ).
 */
static const uint8_t font5x7[91][5] = {
    {0x00,0x00,0x00,0x00,0x00}, /* ' ' */ {0x00,0x00,0x5F,0x00,0x00}, /* '!' */
    {0x00,0x07,0x00,0x07,0x00}, /* '"' */ {0x14,0x7F,0x14,0x7F,0x14}, /* '#' */
    {0x24,0x2A,0x7F,0x2A,0x12}, /* '$' */ {0x23,0x13,0x08,0x64,0x62}, /* '%' */
    {0x36,0x49,0x55,0x22,0x50}, /* '&' */ {0x00,0x05,0x03,0x00,0x00}, /* ''' */
    {0x00,0x1C,0x22,0x41,0x00}, /* '(' */ {0x00,0x41,0x22,0x1C,0x00}, /* ')' */
    {0x14,0x08,0x3E,0x08,0x14}, /* '*' */ {0x08,0x08,0x3E,0x08,0x08}, /* '+' */
    {0x00,0x50,0x30,0x00,0x00}, /* ',' */ {0x08,0x08,0x08,0x08,0x08}, /* '-' */
    {0x00,0x60,0x60,0x00,0x00}, /* '.' */ {0x20,0x10,0x08,0x04,0x02}, /* '/' */
    {0x3E,0x51,0x49,0x45,0x3E}, /* '0' */ {0x00,0x42,0x7F,0x40,0x00}, /* '1' */
    {0x42,0x61,0x51,0x49,0x46}, /* '2' */ {0x21,0x41,0x45,0x4B,0x31}, /* '3' */
    {0x18,0x14,0x12,0x7F,0x10}, /* '4' */ {0x27,0x45,0x45,0x45,0x39}, /* '5' */
    {0x3C,0x4A,0x49,0x49,0x30}, /* '6' */ {0x01,0x71,0x09,0x05,0x03}, /* '7' */
    {0x36,0x49,0x49,0x49,0x36}, /* '8' */ {0x06,0x49,0x49,0x29,0x1E}, /* '9' */
    {0x00,0x36,0x36,0x00,0x00}, /* ':' */ {0x00,0x56,0x36,0x00,0x00}, /* ';' */
    {0x08,0x14,0x22,0x41,0x00}, /* '<' */ {0x14,0x14,0x14,0x14,0x14}, /* '=' */
    {0x00,0x41,0x22,0x14,0x08}, /* '>' */ {0x02,0x01,0x51,0x09,0x06}, /* '?' */
    {0x32,0x49,0x79,0x41,0x3E}, /* '@' */ {0x7E,0x11,0x11,0x11,0x7E}, /* 'A' */
    {0x7F,0x49,0x49,0x49,0x36}, /* 'B' */ {0x3E,0x41,0x41,0x41,0x22}, /* 'C' */
    {0x7F,0x41,0x41,0x22,0x1C}, /* 'D' */ {0x7F,0x49,0x49,0x49,0x41}, /* 'E' */
    {0x7F,0x09,0x09,0x09,0x01}, /* 'F' */ {0x3E,0x41,0x49,0x49,0x7A}, /* 'G' */
    {0x7F,0x08,0x08,0x08,0x7F}, /* 'H' */ {0x00,0x41,0x7F,0x41,0x00}, /* 'I' */
    {0x20,0x40,0x41,0x3F,0x01}, /* 'J' */ {0x7F,0x08,0x14,0x22,0x41}, /* 'K' */
    {0x7F,0x40,0x40,0x40,0x40}, /* 'L' */ {0x7F,0x02,0x0C,0x02,0x7F}, /* 'M' */
    {0x7F,0x04,0x08,0x10,0x7F}, /* 'N' */ {0x3E,0x41,0x41,0x41,0x3E}, /* 'O' */
    {0x7F,0x09,0x09,0x09,0x06}, /* 'P' */ {0x3E,0x41,0x51,0x21,0x5E}, /* 'Q' */
    {0x7F,0x09,0x19,0x29,0x46}, /* 'R' */ {0x46,0x49,0x49,0x49,0x31}, /* 'S' */
    {0x01,0x01,0x7F,0x01,0x01}, /* 'T' */ {0x3F,0x40,0x40,0x40,0x3F}, /* 'U' */
    {0x1F,0x20,0x40,0x20,0x1F}, /* 'V' */ {0x3F,0x40,0x38,0x40,0x3F}, /* 'W' */
    {0x63,0x14,0x08,0x14,0x63}, /* 'X' */ {0x07,0x08,0x70,0x08,0x07}, /* 'Y' */
    {0x61,0x51,0x49,0x45,0x43}, /* 'Z' */ {0x00,0x7F,0x41,0x41,0x00}, /* '[' */
    {0x02,0x04,0x08,0x10,0x20}, /* '\' */ {0x00,0x41,0x41,0x7F,0x00}, /* ']' */
    {0x04,0x02,0x01,0x02,0x04}, /* '^' */ {0x40,0x40,0x40,0x40,0x40}, /* '_' */
    {0x00,0x01,0x02,0x04,0x00}, /* '`' */ {0x20,0x54,0x54,0x54,0x78}, /* 'a' */
    {0x7F,0x48,0x44,0x44,0x38}, /* 'b' */ {0x38,0x44,0x44,0x44,0x20}, /* 'c' */
    {0x38,0x44,0x44,0x48,0x7F}, /* 'd' */ {0x38,0x54,0x54,0x54,0x18}, /* 'e' */
    {0x08,0x7E,0x09,0x01,0x02}, /* 'f' */ {0x0C,0x52,0x52,0x52,0x3E}, /* 'g' */
    {0x7F,0x08,0x04,0x04,0x78}, /* 'h' */ {0x00,0x44,0x7D,0x40,0x00}, /* 'i' */
    {0x20,0x40,0x44,0x3D,0x00}, /* 'j' */ {0x7F,0x10,0x28,0x44,0x00}, /* 'k' */
    {0x00,0x41,0x7F,0x40,0x00}, /* 'l' */ {0x7C,0x04,0x18,0x04,0x78}, /* 'm' */
    {0x7C,0x08,0x04,0x04,0x78}, /* 'n' */ {0x38,0x44,0x44,0x44,0x38}, /* 'o' */
    {0x7C,0x14,0x14,0x14,0x08}, /* 'p' */ {0x08,0x14,0x14,0x18,0x7C}, /* 'q' */
    {0x7C,0x08,0x04,0x04,0x08}, /* 'r' */ {0x48,0x54,0x54,0x54,0x20}, /* 's' */
    {0x04,0x3F,0x44,0x40,0x20}, /* 't' */ {0x3C,0x40,0x40,0x20,0x7C}, /* 'u' */
    {0x1C,0x20,0x40,0x20,0x1C}, /* 'v' */ {0x3C,0x40,0x30,0x40,0x3C}, /* 'w' */
    {0x44,0x28,0x10,0x28,0x44}, /* 'x' */ {0x0C,0x50,0x50,0x50,0x3C}, /* 'y' */
    {0x44,0x64,0x54,0x4C,0x44}, /* 'z' */
};

static const uint8_t glyph_special[6][5] = {
    {0x08,0x1C,0x3E,0x7F,0x00}, /* 0x01: ◄ */
    {0x00,0x7F,0x3E,0x1C,0x08}, /* 0x02: ► */
    {0x20,0x30,0x3C,0x30,0x20}, /* 0x03: ▲ */
    {0x02,0x06,0x1E,0x06,0x02}, /* 0x04: ▼ */
    {0x60,0x58,0x46,0x58,0x60}, /* 0x05: Δ */
    {0x7C,0x10,0x10,0x0C,0x10}, /* 0x06: µ */
};

static const uint8_t *lookup5x7(unsigned ch) {
    if (ch >= 1 && ch <= 6) return glyph_special[ch - 1];
    if (ch < 32 || ch > 122) ch = '?';
    return font5x7[ch - 32];
}

int ui_text5x7(int x, int y, const char *s, uint16_t fg, uint16_t bg, int transparent) {
    for (; *s; s++, x += 6) {
        const uint8_t *g = lookup5x7((uint8_t)*s);
        if (!transparent && x >= 0 && x + 6 <= LCD_W && y >= 0 && y + 7 <= LCD_H) {
            lcd_window((uint16_t)x, (uint16_t)y, (uint16_t)(x + 5), (uint16_t)(y + 6));
            for (int r = 0; r < 7; r++) {
                uint8_t bit = (uint8_t)(1u << r);
                for (int c = 0; c < 5; c++) lcd_push((g[c] & bit) ? fg : bg);
                lcd_push(bg);
            }
        } else {
            for (int r = 0; r < 7; r++) {
                uint8_t bit = (uint8_t)(1u << r);
                for (int c = 0; c < 5; c++)
                    if (g[c] & bit) put_px(x + c, y + r, fg);
                    else if (!transparent) put_px(x + c, y + r, bg);
            }
        }
    }
    return x;
}

static int str_len_px5x7(const char *s) {
    int n = 0;
    while (s[n]) n++;
    return n ? n * 6 - 1 : 0;
}

static void ui_text5x7_centered(int x, int w, int y, const char *s, uint16_t fg, uint16_t bg, int transp) {
    int tw = str_len_px5x7(s);
    ui_text5x7(x + (w - tw) / 2, y, s, fg, bg, transp);
}

/* Crisp 12x16 bitmap text scaled from font8x8 (1.5x X via bit map, 2x Y) — zero extra font table! */
int ui_text_scaled12x16(int x, int y, const char *s, uint16_t fg, uint16_t bg) {
    static const uint8_t xmap[12] = {0, 0, 1, 2, 2, 3, 4, 4, 5, 6, 6, 7};
    for (; *s && x + 12 <= LCD_W; s++, x += 12) {
        unsigned ch = (uint8_t)*s;
        if (ch < 32 || ch > 126) ch = '?';
        const uint8_t *g = font8x8[ch - 32];
        lcd_window((uint16_t)x, (uint16_t)y, (uint16_t)(x + 11), (uint16_t)(y + 15));
        for (int r = 0; r < 16; r++) {
            uint8_t row = g[r >> 1];
            for (int c = 0; c < 12; c++)
                lcd_push((row & (0x80u >> xmap[c])) ? fg : bg);
        }
    }
    return x;
}

/* Draw rising (edge==0) or falling (edge==1) trigger edge glyph, 7x7 px. */
static void draw_edge_icon(int x, int y, int falling, uint16_t fg) {
    if (!falling) {
        hspan(x, y + 6, 3, fg);
        vspan(x + 3, y, 7, fg);
        hspan(x + 4, y, 3, fg);
        put_px(x + 2, y + 2, fg);
        put_px(x + 4, y + 2, fg);
    } else {
        hspan(x, y, 3, fg);
        vspan(x + 3, y, 7, fg);
        hspan(x + 4, y + 6, 3, fg);
        put_px(x + 2, y + 4, fg);
        put_px(x + 4, y + 4, fg);
    }
}

/* ---- Waveform graticule (precomputed row kinds: zero modulo in inner loop) ---- */
static uint8_t g_row_kind[PLOT_H];   /* 0=empty, 1=mid, 2=div, 3=tick */
static uint8_t g_row_ready;

static void init_row_kinds(void) {
    if (g_row_ready) return;
    for (int y = 0; y < PLOT_H; y++) {
        if (y == PLOT_H / 2) g_row_kind[y] = 1;
        else if ((y % DIV_Y) == 0) g_row_kind[y] = 2;
        else if (((y - PLOT_H / 2) % 4) == 0) g_row_kind[y] = 3;
        else g_row_kind[y] = 0;
    }
    g_row_ready = 1;
}

static inline int code_to_y(int code) {
    /* Map 8 divisions (codes 28..227, 25 codes/div) linearly onto 0..PLOT_H-1 (176 px). */
    int y = ((227 - code) * (PLOT_H - 1)) / 199;
    return y < 0 ? 0 : y > PLOT_H - 1 ? PLOT_H - 1 : y;
}

static inline uint16_t grid_px(int x, int y, int col_kind) {
    uint8_t rk = g_row_kind[y];
    if (col_kind == 1) {
        if (rk == 1) return UI_C_GRID_MID;
        return (y & 1) == 0 ? UI_C_GRID_MID : UI_C_BG;
    }
    if (rk == 1) return (x & 1) == 0 ? UI_C_GRID_MID : UI_C_BG;
    if (col_kind == 2 && (y % 4) == 0) return UI_C_GRID;
    if (rk == 2 && (x % 5) == 0) return UI_C_GRID;
    if (rk == 3 && x >= PLOT_W / 2 - 2 && x <= PLOT_W / 2 + 2) return UI_C_GRID_MID;
    if (col_kind == 3 && y >= PLOT_H / 2 - 2 && y <= PLOT_H / 2 + 2) return UI_C_GRID_MID;
    return UI_C_BG;
}

static void draw_col(int x, int y0, int y1) {
    int ck = 0;
    if (x == PLOT_W / 2) ck = 1;
    else if ((x % DIV_X) == 0) ck = 2;
    else if ((x % SUB_X) == 0) ck = 3;

    if (g_persist_mode && y0 >= 0) persist_stamp_span(x, y0, y1);

    lcd_window((uint16_t)(PLOT_X + x), PLOT_Y, (uint16_t)(PLOT_X + x), (uint16_t)(PLOT_Y + PLOT_H - 1));
    if (y0 < 0) {
        if (!g_persist_mode) {
            for (int y = 0; y < PLOT_H; y++) lcd_push(grid_px(x, y, ck));
        } else {
            for (int y = 0; y < PLOT_H; y++) {
                uint8_t pa = persist_get(x, y);
                lcd_push(pa ? g_persist_col[pa] : grid_px(x, y, ck));
            }
        }
        return;
    }
#if UI_PHOSPHOR_ENVELOPE
    int thick = y1 - y0;
    for (int y = 0; y < PLOT_H; y++) {
        if (y >= y0 && y <= y1) {
            if (thick >= 6 && y > y0 + 1 && y < y1 - 1) lcd_push(UI_C_CH1_MID);
            else lcd_push(UI_C_CH1);
        } else if (y == y0 - 1 || y == y1 + 1) {
            lcd_push(UI_C_CH1_GLOW);
        } else if (g_persist_mode) {
            uint8_t pa = persist_get(x, y);
            lcd_push(pa ? g_persist_col[pa] : grid_px(x, y, ck));
        } else {
            lcd_push(grid_px(x, y, ck));
        }
    }
#else
    for (int y = 0; y < PLOT_H; y++) {
        if (y >= y0 && y <= y1) lcd_push(UI_C_CH1);
        else if (g_persist_mode) {
            uint8_t pa = persist_get(x, y);
            lcd_push(pa ? g_persist_col[pa] : grid_px(x, y, ck));
        } else {
            lcd_push(grid_px(x, y, ck));
        }
    }
#endif
}

/* Format signed trigger Δt from screen center to trigger column (in s). */
static void fmt_delta_t(char *out, int trig_pos, uint32_t tdiv_ns_val) {
    int32_t dx = (PLOT_W / 2) - trig_pos;   /* positive when trigger is left of center */
    float dt_s = (float)dx * ((float)tdiv_ns_val * 1e-9f) / (float)DIV_X;
    char tmp[16];
    int k = 0;
    out[k++] = 0x05;  /* Δ glyph */
    out[k++] = dt_s < 0.0f ? '-' : '+';
    if (dt_s < 0.0f) dt_s = -dt_s;
    const char *p = fmt_si(tmp, dt_s, "s", 1);
    while (*p && k < 14) out[k++] = *p++;
    out[k] = 0;
}

static void draw_dt_badge(int show) {
    if (g_dt_overlay_drawn) {
        /* Restore underlying columns cleanly when moving/hiding pill. */
        int x0 = g_dt_x0, x1 = g_dt_x0 + g_dt_w - 1;
        for (int x = x0; x <= x1 && x < PLOT_W; x++) draw_col(x, -1, -1);
        g_dt_overlay_drawn = 0;
    }
    if (!show || g_last_run || g_last_trig_pos == PLOT_W / 2) return;
    char buf[16];
    fmt_delta_t(buf, g_last_trig_pos, g_last_tdiv_ns);
    int w = str_len_px5x7(buf) + 8;
    int x = PLOT_X + PLOT_W - w - 4;
    int y = PLOT_Y + 4;
    ui_fill_round_rect(x, y, w, 11, 3, UI_C_PANEL, UI_C_MAGENTA);
    ui_text5x7(x + 4, y + 2, buf, UI_C_MAGENTA, UI_C_PANEL, 1);
    g_dt_x0 = (int16_t)(x - PLOT_X);
    g_dt_w = (int16_t)w;
    g_dt_overlay_drawn = 1;
}

/* ---- Chrome rendering --------------------------------------------------- */
void ui_draw_static(void) {
    init_row_kinds();
    g_dt_overlay_drawn = 0;
    g_prev_tx = -1;
    g_menu_drawn = 0;
    g_gen_drawn = 0;
    lcd_fill(0, 0, LCD_W, LCD_H, UI_C_BG);
    lcd_fill(0, 0, LCD_W, TOP_BAR_H, UI_C_PANEL);
    hspan(0, TOP_BAR_H, LCD_W, UI_C_GRID);
    /* Graticule frame */
    draw_rect_border(PLOT_X - 1, FRAME_Y0, PLOT_W + 2, FRAME_Y1 - FRAME_Y0 + 1, UI_C_GRID);
    for (int x = 0; x < PLOT_W; x++) draw_col(x, -1, -1);
    /* Bottom dock rail */
    hspan(0, DOCK_Y, LCD_W, UI_C_GRID);
    lcd_fill(0, DOCK_Y + 1, LCD_W, LCD_H - DOCK_Y - 1, UI_C_DOCK);
}

static void draw_trig_caret(int trig_pos) {
    int tx = PLOT_X + trig_pos;
    if (tx < PLOT_X) tx = PLOT_X;
    if (tx > PLOT_X + PLOT_W - 1) tx = PLOT_X + PLOT_W - 1;
    hspan(tx - 3, FRAME_Y0 - 1, 7, UI_C_MAGENTA);
    hspan(tx - 2, FRAME_Y0,     5, UI_C_MAGENTA);
    hspan(tx - 1, FRAME_Y0 + 1, 3, UI_C_MAGENTA);
    put_px(tx,    FRAME_Y0 + 2,    UI_C_MAGENTA);
}

void ui_draw_trace(const span_t *sp) {
    g_menu_drawn = 0;
    g_gen_drawn = 0;
    for (int x = 0; x < PLOT_W; x++) {
        if (sp[x].lo < 0) draw_col(x, -1, -1);
        else draw_col(x, code_to_y(sp[x].hi), code_to_y(sp[x].lo));
    }
    /* Keep the full crisp ▼ trigger caret painted on top of every frame! */
    draw_trig_caret(g_last_trig_pos);
    if (!g_last_run && g_last_trig_pos != PLOT_W / 2) {
        g_dt_overlay_drawn = 0;   /* columns just painted underneath */
        draw_dt_badge(1);
    }
}

void ui_draw_markers(const scope_state_t *s) {
    g_last_run = s->run;
    g_last_trig_pos = s->trig_pos;
    g_last_tdiv_ns = tdiv_ns[s->tdiv];

    /* Left margin (x=0..8): yellow "1▸" ground reference tag */
    lcd_fill(0, PLOT_Y, PLOT_X - 1, PLOT_H, UI_C_BG);
    int gy = PLOT_Y + code_to_y(ADC_CENTER + s->offset);
    if (gy < PLOT_Y + 4) gy = PLOT_Y + 4;
    if (gy > PLOT_Y + PLOT_H - 5) gy = PLOT_Y + PLOT_H - 5;
    lcd_fill(0, gy - 4, 7, 9, UI_C_CH1);
    put_px(7, gy - 2, UI_C_CH1);
    hspan(7, gy - 1, 2, UI_C_CH1);
    hspan(7, gy,     2, UI_C_CH1);
    hspan(7, gy + 1, 2, UI_C_CH1);
    put_px(7, gy + 2, UI_C_CH1);
    /* Crisp '1' pixel glyph inside tag */
    put_px(2, gy - 2, UI_C_BG);
    vspan(3, gy - 2, 5, UI_C_BG);
    hspan(2, gy + 2, 3, UI_C_BG);

    /* Right margin (x=311..319): cyan "◀" trigger level caret */
    lcd_fill(PLOT_X + PLOT_W + 1, PLOT_Y, LCD_W - (PLOT_X + PLOT_W + 1), PLOT_H, UI_C_BG);
    int ty = PLOT_Y + code_to_y(s->trig_level);
    if (ty < PLOT_Y + 3) ty = PLOT_Y + 3;
    if (ty > PLOT_Y + PLOT_H - 4) ty = PLOT_Y + PLOT_H - 4;
    put_px(311, ty, UI_C_CYAN);
    vspan(312, ty - 1, 3, UI_C_CYAN);
    vspan(313, ty - 2, 5, UI_C_CYAN);
    lcd_fill(314, ty - 3, 5, 7, UI_C_CYAN);

    /* Top graticule border strip: restore old caret rows (y=20,21 + 2 plot tip rows) cleanly */
    if (g_prev_tx >= 0) {
        int px0 = g_prev_tx - 1, px1 = g_prev_tx + 1;
        if (px0 < 0) px0 = 0;
        if (px1 >= PLOT_W) px1 = PLOT_W - 1;
        for (int gx = px0; gx <= px1; gx++) {
            int ck = (gx == PLOT_W / 2) ? 1 : ((gx % DIV_X) == 0 ? 2 : ((gx % SUB_X) == 0 ? 3 : 0));
            put_px(PLOT_X + gx, FRAME_Y0 + 1, grid_px(gx, 0, ck));
            put_px(PLOT_X + gx, FRAME_Y0 + 2, grid_px(gx, 1, ck));
        }
    }
    hspan(0, FRAME_Y0 - 1, LCD_W, UI_C_GRID);
    hspan(PLOT_X - 1, FRAME_Y0, PLOT_W + 2, UI_C_GRID);
    draw_trig_caret(s->trig_pos);
    int tx = PLOT_X + s->trig_pos;
    if (tx < PLOT_X) tx = PLOT_X;
    if (tx > PLOT_X + PLOT_W - 1) tx = PLOT_X + PLOT_W - 1;
    g_prev_tx = (int16_t)(tx - PLOT_X);

    /* When stopped and panned away from center, show Δt pill in graticule */
    draw_dt_badge(!s->run && s->trig_pos != PLOT_W / 2);
}

void ui_draw_gen_marker(int on) {
    if (on) {
        ui_fill_pill(216, 3, 26, 14, UI_C_ORANGE, UI_C_ORANGE);
        ui_text5x7_centered(216, 26, 7, "GEN", UI_C_BG, UI_C_ORANGE, 1);
    } else {
        ui_fill_pill(216, 3, 26, 14, UI_C_PANEL, UI_C_GRID);
        ui_text5x7_centered(216, 26, 7, "GEN", UI_C_DIM, UI_C_PANEL, 1);
    }
}

void ui_draw_usb(int state) {
    g_last_usb_state = (uint8_t)state;
    if (state == 1) {
        /* Actively streaming frames */
        ui_fill_pill(244, 3, 22, 14, UI_C_CYAN, UI_C_CYAN);
        ui_text5x7_centered(244, 22, 7, "USB", UI_C_BG, UI_C_CYAN, 1);
    } else if (state == 2) {
        /* Plugged in / enumerated on PC, idle */
        ui_fill_pill(244, 3, 22, 14, UI_C_PANEL, UI_C_CYAN);
        ui_text5x7_centered(244, 22, 7, "USB", UI_C_CYAN, UI_C_PANEL, 1);
    } else {
        lcd_fill(244, 3, 22, 14, UI_C_PANEL);
    }
}

void ui_draw_batt(int pct) {
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    uint16_t col = pct <= 20 ? UI_C_RED : (pct <= 40 ? UI_C_CH1 : UI_C_GREEN);

    lcd_fill(281, 2, 38, 16, UI_C_PANEL);
    char b[8];
    char *p = fmt_u(b, (uint32_t)pct, 1);
    int w = str_len_px5x7(p);
    ui_text5x7(300 - w - 1, 7, p, col, UI_C_PANEL, 1);

    /* 16x10 battery shell + 2x4 nub at x=301..318, y=5..14 */
    draw_rect_border(301, 5, 15, 10, UI_C_MUTED);
    lcd_fill(316, 8, 2, 4, UI_C_MUTED);
    int fill_w = (11 * pct + 50) / 100;
    if (fill_w < 1 && pct > 0) fill_w = 1;
    if (fill_w > 11) fill_w = 11;
    lcd_fill(303, 7, fill_w, 6, col);
}

static void fmt_rate_short(char *out, uint32_t hz) {
    char tmp[16];
    const char *p = fmt_si(tmp, (float)hz, "S/s", 1);
    int k = 0;
    while (*p && k < 8) out[k++] = *p++;
    out[k] = 0;
}

static void draw_softkey(int x, int w, int active, uint16_t accent, const char *title, const char *keys) {
    uint16_t bg = active ? accent : UI_C_PANEL;
    uint16_t bd = active ? accent : UI_C_GRID;
    uint16_t fg_title = active ? UI_C_BG : UI_C_MUTED;
    uint16_t fg_keys  = active ? UI_C_BG : UI_C_TEXT;
    ui_fill_round_rect(x, ROW2_Y, w, ROW2_H, 3, bg, bd);
    ui_text5x7_centered(x, w, ROW2_Y + 2, title, fg_title, bg, 1);
    ui_text5x7_centered(x, w, ROW2_Y + 11, keys, fg_keys, bg, 1);
}

void ui_draw_bars(const scope_state_t *s, int uncal) {
    char b[16], rbuf[12], tbuf[12];
    g_last_run = s->run;
    g_last_trig_pos = s->trig_pos;
    g_last_tdiv_ns = tdiv_ns[s->tdiv];

    /* Clear top status bar area up to battery slot */
    lcd_fill(0, 0, 281, TOP_BAR_H, UI_C_PANEL);

    /* 1. RUN / STOP pill (x=2..39) */
    uint16_t run_bg = s->run ? UI_C_GREEN : UI_C_RED;
    uint16_t run_fg = s->run ? UI_C_BG : C_WHITE;
    ui_fill_pill(2, 3, 37, 14, run_bg, run_bg);
    ui_text5x7_centered(2, 37, 7, s->run ? "RUN" : "STOP", run_fg, run_bg, 1);

    /* 2. Timebase (x=42..80) */
    const char *tb = fmt_si(b, (float)tdiv_ns[s->tdiv] * 1e-9f, "s", 1);
    ui_text5x7_centered(41, 40, 7, tb, UI_C_TEXT, UI_C_PANEL, 1);

    /* 3. Sample rate pill (x=83..131) */
    rate_cfg_t rc = units_rate_for_tdiv(tdiv_ns[s->tdiv]);
    fmt_rate_short(rbuf, rc.rate_hz);
    ui_fill_pill(83, 3, 49, 14, UI_C_BG, UI_C_GRID);
    ui_text5x7_centered(83, 49, 7, rbuf, UI_C_CYAN, UI_C_BG, 1);

    /* 4. Trigger mode + edge glyph + voltage readout (x=134..213) */
    static const char *tmode_ch[3] = {"A", "N", "S"};
    ui_fill_pill(134, 3, 80, 14, UI_C_BG, UI_C_GRID);
    ui_text5x7(139, 7, tmode_ch[s->trig_mode % 3], UI_C_CYAN, UI_C_BG, 1);
    draw_edge_icon(147, 6, s->edge, UI_C_CYAN);
    float tv = units_code_to_volts(s->trig_level, s->vdiv, s->offset, s->probe_x10);
    char *p = fmt_si(tbuf, tv < 0 ? -tv : tv, "V", 0);
    char vstr[12];
    int k = 0;
    if (tv < -0.0005f) vstr[k++] = '-';
    while (*p && k < 9) vstr[k++] = *p++;
    vstr[k] = 0;
    ui_text5x7(157, 7, vstr, UI_C_TEXT, UI_C_BG, 1);

    /* 5. GEN / USB / Uncal badges (clean 3 px gap before "100" battery % at x=282) */
    ui_draw_gen_marker(s->gen.on);
    if (g_last_usb_state) ui_draw_usb(g_last_usb_state);
    if (uncal) {
        ui_fill_pill(268, 3, 10, 14, UI_C_RED, UI_C_RED);
        ui_text5x7_centered(268, 10, 7, "!", C_WHITE, UI_C_RED, 1);
    }

    /* Bottom Dock Row 1: CH1 card (x=2..98, y=200..218) */
    lcd_fill(0, ROW1_Y, 100, ROW1_H, UI_C_DOCK);
    ui_fill_round_rect(2, ROW1_Y, 97, ROW1_H, 3, UI_C_PANEL, UI_C_CH1);
    lcd_fill(2, ROW1_Y + 2, 3, ROW1_H - 4, UI_C_CH1);
    ui_fill_round_rect(7, ROW1_Y + 3, 10, 13, 2, UI_C_CH1, UI_C_CH1);
    ui_text5x7(10, ROW1_Y + 6, "1", UI_C_BG, UI_C_CH1, 1);
    const char *vd = fmt_si(b, (float)vdiv_mv[s->vdiv] * 1e-3f * (s->probe_x10 ? 10.0f : 1.0f), "V", 1);
    ui_text5x7(20, ROW1_Y + 6, vd, UI_C_CH1, UI_C_PANEL, 1);
    ui_text5x7(68, ROW1_Y + 2, s->coupling_dc ? "DC" : "AC", UI_C_CYAN, UI_C_PANEL, 1);
    ui_text5x7(68, ROW1_Y + 10, s->probe_x10 ? "10X" : "1X", s->probe_x10 ? UI_C_MAGENTA : UI_C_TEXT, UI_C_PANEL, 1);

    /* Bottom Dock Row 2: 4 modal softkey buttons showing Wheel (◄►) & Up/Down (▲▼)
     * Split strings after \xNN so hex letters (F, A, ...) aren't absorbed into the escape! */
    draw_softkey(  2, 77, s->ctl == CTL_TIME_VOLT,  UI_C_CH1,    "SCALE",    "\x01\x02" "t  " "\x03\x04" "V");
    draw_softkey( 81, 77, s->ctl == CTL_POS_OFFSET, UI_C_CH1,    "POSITION", "\x01\x02" "t  " "\x03\x04" "O");
    draw_softkey(160, 77, s->ctl == CTL_POS_LEVEL,  UI_C_CYAN,   "TRIGGER",  "\x01\x02" "t  " "\x03\x04" "T");
    if (s->ctl == CTL_GEN) {
        char gbuf[14];
        int n = 0;
        const char *gp = s->gen.wave == GEN_DC ? "DC" : fmt_si(b, (float)s->gen.freq_hz, "Hz", 1);
        while (*gp && n < 11) gbuf[n++] = *gp++;
        if (s->gen.fine && s->gen.wave != GEN_DC && n < 11) gbuf[n++] = '~';
        gbuf[n] = 0;
        draw_softkey(239, 79, 1, UI_C_ORANGE, gbuf, "\x01\x02" "F  " "\x03\x04" "A");
    } else {
        draw_softkey(239, 79, 0, UI_C_ORANGE, "GEN OUT", "\x01\x02" "F  " "\x03\x04" "A");
    }

    draw_dt_badge(!s->run && s->trig_pos != PLOT_W / 2);
}

void ui_draw_meas(const scope_state_t *s, const meas_t *m) {
    static const uint16_t card_x[3] = {101, 174, 247};
    float vpc = units_volts_per_code(s->vdiv, s->probe_x10);
    float zero = (float)(ADC_CENTER + s->offset);
    char b[16], val[16];
    for (int i = 0; i < 3; i++) {
        int x = card_x[i];
        ui_fill_round_rect(x, ROW1_Y, 71, ROW1_H, 3, UI_C_PANEL, UI_C_GRID);
        lcd_fill(x, ROW1_Y + 3, 2, ROW1_H - 6, UI_C_CH1);
        int kind = s->meas_sel[i], unit;
        float v;
        ui_text5x7(x + 5, ROW1_Y + 2, meas_tag(kind), UI_C_MUTED, UI_C_PANEL, 1);
        int ok = meas_value(m, kind, vpc, zero, &v, &unit);
        const char *p = "---";
        if (ok) {
            if (unit == MEAS_U_PCT) {
                char *q = fmt_u(b, (uint32_t)(v + 0.5f), 1);
                int k = 0;
                while (*q && k < 10) val[k++] = *q++;
                val[k++] = '%'; val[k] = 0;
                p = val;
            } else {
                p = fmt_si(b, v, unit == MEAS_U_HZ ? "Hz" : unit == MEAS_U_S ? "s" : "V", 0);
            }
        }
        ui_text5x7(x + 5, ROW1_Y + 10, p, ok ? UI_C_TEXT : UI_C_DIM, UI_C_PANEL, 1);
    }
}

/* ---- Toast overlay (inside top bar) ------------------------------------- */
void ui_toast(const char *msg) {
    ui_fill_pill(TOAST_X, 3, TOAST_W, 14, UI_C_CH1, UI_C_CH1);
    ui_text5x7_centered(TOAST_X, TOAST_W, 7, msg, UI_C_BG, UI_C_CH1, 1);
}

void ui_toast_clear(void) {
    lcd_fill(TOAST_X, 2, TOAST_W, 16, UI_C_PANEL);
}

/* ---- Overlays: Settings menu & Generator page (OpenOSC high-contrast cards) ---- */
static char *fmt_dv(char *b, int dv) {
    b[0] = (char)('0' + dv / 10); b[1] = '.'; b[2] = (char)('0' + dv % 10); b[3] = 'V'; b[4] = 0;
    return b;
}

static char *fmt_hz_mhz(char *b, uint32_t mhz, int w) {
    uint32_t hz = mhz / 1000u, fr = mhz % 1000u;
    int dec = hz < 1000u ? 3 : hz < 10000u ? 2 : 1;
    char t[12];
    int k = 0;
    const char *p = fmt_u(t, hz, 1);
    while (*p) b[k++] = *p++;
    b[k++] = '.';
    if (dec == 2) fr /= 10u; else if (dec == 1) fr /= 100u;
    p = fmt_u(t, fr, dec);
    for (; *p; p++) b[k++] = *p == ' ' ? '0' : *p;
    b[k++] = 'H'; b[k++] = 'z';
    while (k < w) b[k++] = ' ';
    b[k] = 0;
    return b;
}

void ui_draw_menu(const scope_state_t *s) {
    static const char *labels[MENU_ITEMS] = {"Coupling", "Probe", "Trigger", "Edge", "Generator",
                                             "Meas 1", "Meas 2", "Meas 3", "Auto off", "Persist"};
    static const char *off_names[AUTO_OFF_NUM] = {"Off", "5 min", "10 min", "30 min"};
    static const char *pers_names[PERSIST_NUM] = {"Off", "500 ms", "1 s", "Inf"};
    static const char *trig_names[] = {"Auto", "Normal", "Single"};
    const char *vals[MENU_ITEMS] = {
        s->coupling_dc ? "DC" : "AC", s->probe_x10 ? "10X" : "1X",
        trig_names[s->trig_mode], s->edge ? "Falling" : "Rising", "open >",
        meas_name(s->meas_sel[0]), meas_name(s->meas_sel[1]), meas_name(s->meas_sel[2]),
        off_names[s->auto_off < AUTO_OFF_NUM ? s->auto_off : 0],
        pers_names[s->persist < PERSIST_NUM ? s->persist : 0],
    };
    const int mx = 42, my = 24, mw = 236, mh = 170;
    int full = !g_menu_drawn;
    g_gen_drawn = 0;
    if (full) {
        ui_fill_round_rect(mx, my, mw, mh, 5, UI_C_PANEL, UI_C_CYAN);
        ui_fill_round_rect(mx + 2, my + 2, mw - 4, 18, 3, UI_C_CYAN, UI_C_CYAN);
        ui_text5x7(mx + 8, my + 8, "SETTINGS", UI_C_BG, UI_C_CYAN, 1);
        ui_text5x7(mx + mw - 66, my + 8, "MODE:CLOSE", UI_C_BG, UI_C_CYAN, 1);
        g_menu_drawn = 1;
    }

    for (int i = 0; i < MENU_ITEMS; i++) {
        int sel = (i == s->menu_item);
        int was_sel = (i == g_prev_menu_item);
        if (!full && sel == was_sel && str_eq(vals[i], g_prev_menu_vals[i])) continue;
        int ry = my + 23 + i * 14;
        uint16_t bg = sel ? UI_C_PANEL_HI : UI_C_PANEL;
        if (sel) {
            ui_fill_round_rect(mx + 6, ry, mw - 12, 13, 2, bg, UI_C_CH1);
            lcd_fill(mx + 6, ry + 2, 3, 9, UI_C_CH1);
        } else {
            lcd_fill(mx + 6, ry, mw - 12, 13, bg);
        }
        ui_text5x7(mx + 14, ry + 3, labels[i], sel ? UI_C_TEXT : UI_C_MUTED, bg, 1);
        ui_text5x7(mx + 114, ry + 3, "\x01", sel ? UI_C_CH1 : UI_C_DIM, bg, 1);
        ui_text5x7(mx + 124, ry + 3, vals[i], UI_C_CH1, bg, 1);
        ui_text5x7(mx + mw - 18, ry + 3, "\x02", sel ? UI_C_CH1 : UI_C_DIM, bg, 1);
        str_copy_n(g_prev_menu_vals[i], vals[i], sizeof g_prev_menu_vals[i]);
    }
    g_prev_menu_item = (int8_t)s->menu_item;
}

void ui_draw_gen(const scope_state_t *s, uint32_t actual_mhz) {
    static const char *labels[GEN_ROWS] = {"Output", "Waveform", "Frequency", "Amplitude", "Offset", "Duty"};
    const gen_cfg_t *g = &s->gen;
    char v[GEN_ROWS][18], b[16];
    const char *p;
    int k;
    p = g->on ? "ON" : "OFF";   for (k = 0; p[k]; k++) v[0][k] = p[k]; v[0][k] = 0;
    p = gen_wave_name(g->wave); for (k = 0; p[k]; k++) v[1][k] = p[k]; v[1][k] = 0;
    p = fmt_si(b, (float)g->freq_hz, "Hz", 1);
    for (k = 0; p[k]; k++) v[2][k] = p[k];
    if (g->fine) { v[2][k++] = ' '; v[2][k++] = 'F'; v[2][k++] = 'I'; v[2][k++] = 'N'; v[2][k++] = 'E'; }
    v[2][k] = 0;
    fmt_dv(v[3], g->amp_dv);
    fmt_dv(v[4], g->wave == GEN_DC ? g->dc_dv : g->offset_dv);
    p = fmt_u(b, g->duty_pct, 1); for (k = 0; p[k]; k++) v[5][k] = p[k]; v[5][k++] = '%';
    if (g->wave != GEN_SQUARE) {
        const char *sq = " (Sq)";
        for (int j = 0; sq[j]; j++) v[5][k++] = sq[j];
    }
    v[5][k] = 0;

    const int gx = 42, gy = 34, gw = 236, gh = 152;
    int full = !g_gen_drawn;
    uint8_t is_dc = (uint8_t)(g->wave == GEN_DC);
    g_menu_drawn = 0;
    if (full) {
        ui_fill_round_rect(gx, gy, gw, gh, 5, UI_C_PANEL, UI_C_ORANGE);
        ui_fill_round_rect(gx + 2, gy + 2, gw - 4, 18, 3, UI_C_ORANGE, UI_C_ORANGE);
        ui_text5x7(gx + 8, gy + 8, "SIGNAL GENERATOR", UI_C_BG, UI_C_ORANGE, 1);
        ui_text5x7(gx + gw - 66, gy + 8, "MODE:CLOSE", UI_C_BG, UI_C_ORANGE, 1);
        ui_text5x7(gx + 14, gy + 126, "ACTUAL:", UI_C_MUTED, UI_C_PANEL, 1);
        ui_text5x7(gx + 14, gy + 138, "PRESS WHEEL ON FREQ: FINE", UI_C_DIM, UI_C_PANEL, 1);
        g_gen_drawn = 1;
    }

    for (int i = 0; i < GEN_ROWS; i++) {
        int sel = (i == s->gen_item);
        int was_sel = (i == g_prev_gen_item);
        uint8_t dim = (uint8_t)((i == 5 && g->wave != GEN_SQUARE) || ((i == 2 || i == 3) && is_dc));
        if (!full && sel == was_sel && dim == g_prev_gen_dim[i] && str_eq(v[i], g_prev_gen_vals[i])) continue;
        int ry = gy + 26 + i * 16;
        uint16_t bg = sel ? UI_C_PANEL_HI : UI_C_PANEL;
        uint16_t acc = dim ? UI_C_DIM : UI_C_ORANGE;
        if (sel) {
            ui_fill_round_rect(gx + 6, ry, gw - 12, 15, 2, bg, acc);
            lcd_fill(gx + 6, ry + 2, 3, 11, acc);
        } else {
            lcd_fill(gx + 6, ry, gw - 12, 15, bg);
        }
        ui_text5x7(gx + 14, ry + 4, labels[i], dim ? UI_C_DIM : (sel ? UI_C_TEXT : UI_C_MUTED), bg, 1);
        ui_text5x7(gx + 114, ry + 4, "\x01", dim ? UI_C_GRID : (sel ? UI_C_ORANGE : UI_C_DIM), bg, 1);
        ui_text5x7(gx + 124, ry + 4, v[i], dim ? UI_C_DIM : (i == 0 && g->on ? UI_C_GREEN : UI_C_CH1), bg, 1);
        ui_text5x7(gx + gw - 18, ry + 4, "\x02", dim ? UI_C_GRID : (sel ? UI_C_ORANGE : UI_C_DIM), bg, 1);
        g_prev_gen_dim[i] = dim;
        str_copy_n(g_prev_gen_vals[i], v[i], sizeof g_prev_gen_vals[i]);
    }
    g_prev_gen_item = (int8_t)s->gen_item;

    if (full || actual_mhz != g_prev_gen_mhz || is_dc != g_prev_gen_dc) {
        char a[24];
        lcd_fill(gx + 60, gy + 125, 110, 10, UI_C_PANEL);
        ui_text5x7(gx + 60, gy + 126, is_dc ? "DC LEVEL" : fmt_hz_mhz(a, actual_mhz, 12), UI_C_TEXT, UI_C_PANEL, 1);
        g_prev_gen_mhz = actual_mhz;
        g_prev_gen_dc = is_dc;
    }
}

/* ---- USB Logger screen (showcases scaled 12x16 bitmap typography) -------- */
static void kv_card(int x, int y, int w, const char *k, const char *v, uint16_t col) {
    ui_fill_round_rect(x, y, w, 34, 4, UI_C_PANEL, UI_C_GRID);
    ui_text5x7(x + 8, y + 5, k, UI_C_MUTED, UI_C_PANEL, 1);
    ui_text_scaled12x16(x + 8, y + 14, v, col, UI_C_PANEL);
}

void ui_draw_logger(uint32_t rate_hz, uint32_t sent, uint32_t dropped, float vmin, float vmax, float vmean,
                    float vdiv_v) {
    char b[16];
    ui_fill_round_rect(12, 26, 296, 22, 4, UI_C_PANEL, UI_C_CYAN);
    ui_text5x7(20, 34, "USB STREAM LOGGER", UI_C_CYAN, UI_C_PANEL, 1);
    ui_text5x7(228, 34, "RUN: STOP", UI_C_TEXT, UI_C_PANEL, 1);

    kv_card(12,  56, 144, "SAMPLE RATE", fmt_si(b, (float)rate_hz, "S/s", 0), UI_C_CYAN);
    kv_card(164, 56, 144, "SCALE / DIV", fmt_si(b, vdiv_v, "V", 1), UI_C_CH1);
    kv_card(12,  98, 144, "SENT",        fmt_u(b, sent, 1), UI_C_TEXT);
    kv_card(164, 98, 144, "DROPPED",     fmt_u(b, dropped, 1), dropped ? UI_C_RED : UI_C_GREEN);
    kv_card(12, 140,  94, "MIN",         fmt_si(b, vmin, "V", 0), UI_C_TEXT);
    kv_card(113,140,  94, "MAX",         fmt_si(b, vmax, "V", 0), UI_C_TEXT);
    kv_card(214,140,  94, "MEAN",        fmt_si(b, vmean, "V", 0), UI_C_CH1);
    ui_text5x7_centered(12, 296, 186, "\x03\x04 ADJUST V/DIV RANGE", UI_C_MUTED, UI_C_BG, 1);
}
