#pragma once
#include <stdint.h>
#include "csv.h"
#include "stream_proto.h"

typedef enum { STREAM_IDLE = 0, STREAM_FRAMES, STREAM_LOG } stream_mode_t;

/* What the scope app does when the host starts/stops the logger or sends remote-control commands. */
typedef struct {
    int  (*log_start)(uint32_t rate_hz);
    void (*log_stop)(void);
    void (*get_state)(sp_state_t *out);
    int  (*ctrl)(sp_cmd_t cmd, uint32_t arg);   /* return 0 on OK, -1 to reject */
} stream_hooks_t;

void stream_init(const stream_hooks_t *h);
void stream_poll(void);
stream_mode_t stream_mode(void);
void stream_frame(const uint8_t *rec, int n, const csv_meta_t *m);
void stream_state(void);   /* push SP_STATE immediately if port is open */
void stream_logmeta(uint32_t rate_hz, uint16_t vdiv_mv, uint8_t probe_x10, uint8_t coupling_dc,
                    int16_t zero_code, uint16_t offset_pwm);
uint32_t stream_log_fit(const uint8_t *s, uint32_t n);
void stream_log_lost(uint32_t n);
void stream_stop_log(void);
void stream_log_stats(uint32_t *sent, uint32_t *dropped);
