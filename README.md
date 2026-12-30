# Portable Resonate resonator bank

**Warning**: this project is work in progress, developed as an experiment with heavy use of AI.

This workspace contains header-only C++ implementations of fixed-frequency and tracking Resonate resonator banks. They use standard C++ and have no Apple Accelerate or platform SIMD dependency. Their hot loops store each real/imaginary component and coefficient in separate arrays, so C++ optimizing compilers can vectorize work across resonators. With Emscripten, `-O3 -msimd128` enables WebAssembly SIMD where supported by the browser. The browser demo lets you switch between the fixed and tangent tracking banks.

The update follows the reference bank equations. Per bin, the raw complex state is updated as `r = (1-alpha) * r + alpha * input * z`, the smoothed state as `s = (1-beta) * s + beta * r`, and the phasor advances as `z = z * exp(i * 2*pi*frequency/sample_rate)`. Time samples are sequential; resonator bins are independent. Optional periodic normalization limits phasor drift.

## Fixed Frequency Bank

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

## Tracking bank

`TrackingResonatorBank` is the tangent-rule tracking implementation. It adapts each resonator’s phasor step from the normalized imaginary part of the phase-difference vector. This avoids `atan2` in the per-sample tracking loop; `copy_frequencies` uses `atan2` only when the caller requests frequency readout. The bank tracks only lanes whose power clears a threshold relative to a smoothed bank peak, and restores the natural frequency below that threshold.

```cpp
#include "resonate/tracking_resonator_bank.hpp"

float natural_frequencies[] = {110.0f, 220.0f, 440.0f};
float alpha[] = {0.01f, 0.015f, 0.02f};
float beta[]  = {0.01f, 0.015f, 0.02f};
float gamma[] = {0.005f, 0.0075f, 0.01f};
resonate::TrackingResonatorBank bank(natural_frequencies, alpha, beta, gamma,
                                     3, 48000.0f, -25.0f);

float input[128] = {};
float power[3 * 3];
float tracked_frequency[3];
bank.process_block(input, 128, 64, power);
bank.copy_frequencies(tracked_frequency);
```

The constructor’s final optional arguments are `power_reference_alpha` (the EWMA coefficient for the bank peak used by the tracking threshold) and `renormalize_period` (phasor correction interval; zero disables periodic correction). The tangent rule’s update is SIMD-ready but uses scalar loops and portable `std::sqrt`; compiler vectorization depends on target and compiler settings.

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
  -sEXPORTED_FUNCTIONS='["_rb_create","_rb_destroy","_rb_size","_rb_reset","_rb_process_block","_trb_create","_trb_destroy","_trb_reset","_trb_process_block","_trb_copy_frequencies","_trb_smoothed_peak_power","_wasm_alloc_f32","_wasm_free"]' \
  -o web/resonator.js
python3 -m http.server 8000 --directory web
```

Then open `http://localhost:8000`. The workflow in `.github/workflows/pages.yml` builds the module and deploys the `web/` folder on pushes to `main`. In the GitHub repository, enable Pages once under **Settings → Pages → Build and deployment → Source → GitHub Actions**.

The separate `web/live.html` page analyzes live microphone input and offers fixed-frequency and frequency-tracking modes. Its bars show each bin’s power divided by the exponentially smoothed bank peak, using a 1-second time constant and clipping to [0, 1] on a [0, 1.1] plot scale. Tracking mode reads this peak directly from the tracking bank; fixed mode computes the same smoothing in JavaScript. `web/spectrogram.html` offers both modes too. In frequency-tracking mode, each resonator is mapped to its tracked-frequency line, and colliding values keep the strongest response. Both pages offer 64, 128, 256, and 512-sample block sizes, with 256 selected by default. Both need HTTPS (or localhost) and microphone permission granted through their **Start microphone** button. They request mono microphone capture and process one input channel; they do not analyze left and right channels separately or explicitly downmix stereo material. Audio is processed in the browser and is not recorded or uploaded. An `AudioWorklet` captures input blocks and transfers them to a Web Worker for WASM analysis, keeping rendering on the main thread.
