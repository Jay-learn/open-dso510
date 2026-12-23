#pragma once
#include <stdint.h>
#include "bytefifo.h"
#include "csv.h"

/* Streaming & remote-control protocol: A5 5A | type | len u16 LE | payload | crc16 LE.
 * SP_INFO..SP_ERR (1..7) are unchanged for full compatibility with tools/dsoproto.py & scope_live.py.
 * SP_STATE (8) carries the full live scope_state_t snapshot for the Web Serial interface. */
enum {
    SP_INFO = 1, SP_FRAME = 2, SP_LOGMETA = 3, SP_LOG = 4, SP_DROP = 5, SP_OK = 6, SP_ERR = 7,
    SP_STATE = 8,
};
#define SP_OVERHEAD    7u       /* sync 2 + type 1 + len 2 + crc 2 */
#define SP_FRAME_META  21u      /* FRAME meta bytes before the u16 sample count */
#define SP_LOGMETA_LEN 12u
#define SP_STATE_LEN   24u
#define SP_LOG_MAX     1024u    /* samples per LOG packet, at most */
#define SP_LINE_MAX    32
#define SP_NUM_RATES   9

extern const uint32_t sp_rates[SP_NUM_RATES];

/* Payload structure for SP_STATE (24 bytes LE). */
typedef struct {
    uint8_t  tdiv, vdiv;
    int16_t  offset;
    int16_t  trig_level;
    int16_t  trig_pos;
    uint8_t  run, coupling_dc, probe_x10, trig_mode, edge, uncal, zeroed;
    uint8_t  ctl, batt_pct;
    uint8_t  gen_on, gen_wave, gen_fine, gen_duty_pct, gen_amp_dv, gen_offset_dv, gen_dc_dv;
    uint32_t gen_freq_hz;
    uint8_t  meas_sel[3];
    uint8_t  auto_off;
    uint8_t  persist;         /* PERSIST_* packed into bits 6..7 of byte 11 (keeps 24 B length) */
} sp_state_t;

/* CRC-16/CCITT-FALSE of p[0..n), continuing from crc (start with 0xFFFF). */
uint16_t sp_crc16(uint16_t crc, const uint8_t *p, uint32_t n);
/* Append one packet whose payload is a[0..alen) then b[0..blen) (either may be empty), all or nothing. */
int sp_put(bytefifo_t *f, uint8_t type, const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen);
uint32_t sp_frame_meta(uint8_t *out, const csv_meta_t *m, uint16_t n);
uint32_t sp_logmeta(uint8_t *out, uint32_t rate_hz, uint16_t vdiv_mv, uint8_t probe_x10,
                    uint8_t coupling_dc, int16_t zero_code, uint16_t offset_pwm);
uint32_t sp_state_pack(uint8_t *out, const sp_state_t *s);
uint32_t sp_u32x2(uint8_t *out, uint32_t a, uint32_t b);
uint32_t sp_info(char *out, uint32_t cap, const char *mode);
int sp_rate_ok(uint32_t hz);

typedef enum {
    SP_CMD_NONE = 0,
    SP_CMD_INFO, SP_CMD_FRAMES, SP_CMD_LOG, SP_CMD_STOP,
    /* Remote-control commands (Web Serial Studio) */
    SP_CMD_STATE,
    SP_CMD_RUN, SP_CMD_TDIV, SP_CMD_VDIV, SP_CMD_OFF,
    SP_CMD_CPL, SP_CMD_PROBE, SP_CMD_TMODE, SP_CMD_EDGE,
    SP_CMD_TLVL, SP_CMD_TPOS,
    SP_CMD_GON, SP_CMD_GWAVE, SP_CMD_GFREQ, SP_CMD_GAMP,
    SP_CMD_GOFF, SP_CMD_GDC, SP_CMD_GDUTY,
    SP_CMD_AUTOSET, SP_CMD_AUTOZERO, SP_CMD_SAVE, SP_CMD_KEY, SP_CMD_PERSIST,
    SP_CMD_BAD
} sp_cmd_t;

typedef struct { char buf[SP_LINE_MAX + 1]; uint8_t n, overflow; } sp_line_t;
int sp_line_feed(sp_line_t *l, uint8_t c);
/* Parse a command line; signed numeric arg (or 0) is returned in *arg. */
sp_cmd_t sp_parse(const char *line, uint32_t *arg);
