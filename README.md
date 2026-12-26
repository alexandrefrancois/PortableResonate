# Portable Resonate resonator bank

**Warning**: this project is work in progress, developed as an experiment with heavy use of AI.

This workspace contains a header-only C++ implementation of the fixed-frequency (non-tracking) Resonate resonator bank. It uses standard C++ and has no Apple Accelerate or platform SIMD dependency. The hot loop stores each real/imaginary component and coefficient in separate arrays, so C++ optimizing compilers can vectorize work across resonators. With Emscripten, `-O3 -msimd128` enables WebAssembly SIMD where supported by the browser.

The update follows the reference bank equations. Per bin, the raw complex state is updated as `r = (1-alpha) * r + alpha * input * z`, the smoothed state as `s = (1-beta) * s + beta * r`, and the phasor advances as `z = z * exp(i * 2*pi*frequency/sample_rate)`. Time samples are sequential; resonator bins are independent. Optional periodic normalization limits phasor drift.

## Example

```cpp
#include "resonate/resonator_bank.hpp"

float frequencies[] = {110.0f, 220.0f, 440.0f};
float alpha[]       = {0.01f, 0.015f, 0.02f};
float beta[]        = {0.01f, 0.015f, 0.02f};
resonate::ResonatorBank bank(frequencies, alpha, beta, 3, 48000.0f);

float input[128] = {};
float power[3 * 3]; // ceil(128 / 64) output frames * 3 bins
bank.process_block(input, 128, 64, power);
```

Check `bank.is_valid()` after construction. `process_sample` is intended for audio callbacks and does not allocate. `process_block` writes row-major smoothed power at each hop boundary and at the final input sample. `copy_magnitude` computes square-root magnitudes from the current state when needed. Call `reset()` to clear all state.

The code is based on the algorithm and public reference implementation described in [Oscillators](https://github.com/alexandrefrancois/Oscillators), released under the MIT License. This implementation is an independent portable C++ translation of its update equations.

## WebAssembly integration

Include the header in an Emscripten translation unit and compile with `-O3 -msimd128`. Bind the class or expose a small C ABI that accepts pointers into `HEAPF32`; create the bank and its buffers once, then call `process_sample` or `process_block` without allocating in the audio processing path. For a browser `AudioWorklet`, build the wasm module ahead of time and keep JS/WASM memory views stable across calls (refresh views if memory grows).

The implementation intentionally avoids explicit architecture intrinsics. This keeps the same source usable with native compilers and Emscripten. WebAssembly SIMD performance depends on compiler vectorization and target support, so benchmark the target browser and bank size.

## Browser demo

The `web/` folder contains an offline generated-tone demo, and `src/wasm_api.cpp` exposes the bank through a small C API. Its light layout and locally bundled logo follow the [Resonate project page](https://alexandrefrancois.org/Resonate/); the logo asset is at `web/assets/resonate-logo.png`. To build and serve it locally with an installed Emscripten SDK:

```sh
em++ src/wasm_api.cpp -I include -std=c++17 -O3 -msimd128 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createResonatorModule \
  -sALLOW_MEMORY_GROWTH=1 \
  -sEXPORTED_RUNTIME_METHODS=HEAPF32 \
  -sEXPORTED_FUNCTIONS='["_rb_create","_rb_destroy","_rb_size","_rb_reset","_rb_process_block","_rb_alloc_f32","_rb_free"]' \
  -o web/resonator.js
python3 -m http.server 8000 --directory web
```

Then open `http://localhost:8000`. The workflow in `.github/workflows/pages.yml` builds the module and deploys the `web/` folder on pushes to `main`. In the GitHub repository, enable Pages once under **Settings → Pages → Build and deployment → Source → GitHub Actions**.

The separate `web/live.html` page analyzes live microphone input, and `web/spectrogram.html` shows its frequency response over time. Both pages offer 64, 128, 256, and 512-sample block sizes, with 256 selected by default. Both need HTTPS (or localhost) and microphone permission granted through their **Start microphone** button. They request mono microphone capture and process one input channel; they do not analyze left and right channels separately or explicitly downmix stereo material. Audio is processed in the browser and is not recorded or uploaded. An `AudioWorklet` captures input blocks and transfers them to a Web Worker for WASM analysis, keeping rendering on the main thread.
