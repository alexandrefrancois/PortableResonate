#include "resonate/resonator_bank.hpp"
#include "resonate/tracking_resonator_bank.hpp"

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <limits>

namespace {

using Bank = resonate::ResonatorBank;
using TrackingBank = resonate::TrackingResonatorBank;

Bank* as_bank(void* handle) noexcept {
    return static_cast<Bank*>(handle);
}

TrackingBank* as_tracking_bank(void* handle) noexcept {
    return static_cast<TrackingBank*>(handle);
}

} // namespace

extern "C" {

// Inputs are copied into the bank during construction. Returns null on invalid
// parameters; the caller owns the returned handle and must destroy it.
void* rb_create(const float* frequencies,
                const float* alpha,
                const float* beta,
                std::size_t count,
                float sample_rate,
                std::uint32_t renormalize_period) {
    Bank* bank = new Bank(frequencies, alpha, beta, count, sample_rate, renormalize_period);
    if (!bank->is_valid()) {
        delete bank;
        return nullptr;
    }
    return bank;
}

void rb_destroy(void* handle) {
    delete as_bank(handle);
}

std::size_t rb_size(void* handle) {
    const Bank* bank = as_bank(handle);
    return bank ? bank->size() : 0;
}

void rb_reset(void* handle) {
    Bank* bank = as_bank(handle);
    if (bank) bank->reset();
}

// Returns the number of output frames written, or -1 if any argument is
// invalid / the output buffer is too small. Each output frame is bin-major
// contiguous power, as produced by ResonatorBank::process_block.
int rb_process_block(void* handle,
                     const float* input,
                     std::size_t input_count,
                     std::size_t hop,
                     float* output,
                     std::size_t output_capacity) {
    Bank* bank = as_bank(handle);
    if (!bank || !bank->is_valid() || !input || !output || input_count == 0 || hop == 0)
        return -1;

    const std::size_t frames = input_count / hop + (input_count % hop != 0 ? 1 : 0);
    const std::size_t bins = bank->size();
    if (frames > static_cast<std::size_t>(std::numeric_limits<int>::max()) ||
        (bins != 0 && frames > std::numeric_limits<std::size_t>::max() / bins) ||
        output_capacity < frames * bins)
        return -1;

    bank->process_block(input, input_count, hop, output);
    return static_cast<int>(frames);
}

// Tracking bank counterpart to rb_create. Inputs are copied during construction.
void* trb_create(const float* natural_frequencies,
                 const float* alpha,
                 const float* beta,
                 const float* gamma,
                 std::size_t count,
                 float sample_rate,
                 float threshold_db,
                 float power_reference_alpha,
                 std::uint32_t renormalize_period) {
    TrackingBank* bank = new TrackingBank(natural_frequencies, alpha, beta, gamma,
                                          count, sample_rate, threshold_db,
                                          power_reference_alpha, renormalize_period);
    if (!bank->is_valid()) {
        delete bank;
        return nullptr;
    }
    return bank;
}

void trb_destroy(void* handle) {
    delete as_tracking_bank(handle);
}

void trb_reset(void* handle) {
    TrackingBank* bank = as_tracking_bank(handle);
    if (bank) bank->reset();
}

int trb_process_block(void* handle,
                      const float* input,
                      std::size_t input_count,
                      std::size_t hop,
                      float* output,
                      std::size_t output_capacity) {
    TrackingBank* bank = as_tracking_bank(handle);
    if (!bank || !bank->is_valid() || !input || !output || input_count == 0 || hop == 0)
        return -1;

    const std::size_t frames = input_count / hop + (input_count % hop != 0 ? 1 : 0);
    const std::size_t bins = bank->size();
    if (frames > static_cast<std::size_t>(std::numeric_limits<int>::max()) ||
        (bins != 0 && frames > std::numeric_limits<std::size_t>::max() / bins) ||
        output_capacity < frames * bins)
        return -1;

    bank->process_block(input, input_count, hop, output);
    return static_cast<int>(frames);
}

int trb_copy_frequencies(void* handle, float* output, std::size_t output_capacity) {
    TrackingBank* bank = as_tracking_bank(handle);
    if (!bank || !bank->is_valid() || !output || output_capacity < bank->size())
        return -1;
    bank->copy_frequencies(output);
    return 0;
}

float trb_smoothed_peak_power(void* handle) {
    const TrackingBank* bank = as_tracking_bank(handle);
    return bank ? bank->smoothed_peak_power() : 0.0f;
}

// Float buffers are allocated in WASM linear memory so JS can fill/read them
// through HEAPF32 without copying arrays through Embind.
float* wasm_alloc_f32(std::size_t count) {
    if (count > std::numeric_limits<std::size_t>::max() / sizeof(float)) return nullptr;
    return static_cast<float*>(std::malloc(count * sizeof(float)));
}

void wasm_free(void* memory) {
    std::free(memory);
}

} // extern "C"
