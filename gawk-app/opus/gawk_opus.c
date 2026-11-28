/* The decoder surface the room voice playout worklet calls (docs/94 D3):
 * fixed-arity wrappers, because opus_decoder_ctl is variadic and a wasm
 * export cannot be. Mono, 48 kHz: what Mumble carries (docs/80 OD31). */
#include <opus.h>

#define GAWK_RATE 48000

OpusDecoder *gawk_dec_create(void) {
  int err = 0;
  OpusDecoder *d = opus_decoder_create(GAWK_RATE, 1, &err);
  return err == OPUS_OK ? d : 0;
}

void gawk_dec_destroy(OpusDecoder *d) { opus_decoder_destroy(d); }

/* A new transmission: Mumble's listeners start each on a fresh decoder
 * (docs/80 §12.8), and a reset decoder is one. */
int gawk_dec_reset(OpusDecoder *d) { return opus_decoder_ctl(d, OPUS_RESET_STATE); }

/* Decodes one packet into pcm (float, max_frames samples of room). data 0
 * conceals max_frames samples (Opus PLC). fec 1 decodes the previous
 * packet's samples from this packet's in-band FEC, or conceals when it
 * carries none. Returns the samples written or a negative Opus error. */
int gawk_dec_decode(OpusDecoder *d, const unsigned char *data, int len, float *pcm, int max_frames, int fec) {
  return opus_decode_float(d, data, len, pcm, max_frames, fec);
}

/* The samples a packet decodes to at 48 kHz, or a negative Opus error. */
int gawk_packet_samples(const unsigned char *data, int len) {
  return opus_packet_get_nb_samples(data, len, GAWK_RATE);
}
