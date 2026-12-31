/*
resonate.hpp - v0.1.0 (2026-12-31)
https://github.com/alexandrefrancois/PortableResonate

MIT License

Copyright(c) 2026 Alexandre R.J.Francois

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files(the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/ or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/

#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <atomic>
#include <vector>

namespace resonate
{
    // Portable fixed-frequency Resonate bank.
    // The data layout is structure-of-arrays so optimizing compilers can vectorize
    // the independent resonator lanes (including with WebAssembly SIMD).
    class ResonatorBank
    {
    public:
        // Frequencies are in Hz. alpha and beta are EWMA coefficients in [0, 1].
        // All input arrays are copied into owned storage. Check is_valid() before use.
        ResonatorBank(const float *frequencies,
                      const float *alpha,
                      const float *beta,
                      std::size_t count,
                      float sample_rate,
                      std::uint32_t renormalize_period = 1024)
            : count_(count),
              renormalize_period_(renormalize_period),
              step_cos_(count), step_sin_(count),
              alpha_(count), one_minus_alpha_(count),
              beta_(count), one_minus_beta_(count),
              zc_(count, 1.0f), zs_(count, 0.0f),
              rc_(count, 0.0f), rs_(count, 0.0f),
              smoothed_c_(count, 0.0f), smoothed_s_(count, 0.0f)
        {
            if (!std::isfinite(sample_rate) || sample_rate <= 0.0f ||
                (count && (!frequencies || !alpha || !beta)))
                return;

            for (std::size_t i = 0; i < count_; ++i)
            {
                if (!std::isfinite(frequencies[i]) || !std::isfinite(alpha[i]) || !std::isfinite(beta[i]) ||
                    frequencies[i] < 0.0f || frequencies[i] > sample_rate * 0.5f ||
                    alpha[i] < 0.0f || alpha[i] > 1.0f ||
                    beta[i] < 0.0f || beta[i] > 1.0f)
                    return;
            }

            constexpr float two_pi = 6.2831853071795864769f;
            for (std::size_t i = 0; i < count_; ++i)
            {
                const float angle = two_pi * frequencies[i] / sample_rate;
                step_cos_[i] = std::cos(angle);
                step_sin_[i] = std::sin(angle);
                alpha_[i] = alpha[i];
                one_minus_alpha_[i] = 1.0f - alpha[i];
                beta_[i] = beta[i];
                one_minus_beta_[i] = 1.0f - beta[i];
            }
            valid_ = true;
        }

        bool is_valid() const noexcept { return valid_; }
        std::size_t size() const noexcept { return valid_ ? count_ : 0; }

        // Process one input sample. If power_out is non-null, write smoothed power
        // (c*c + s*s) for each resonator. No allocation occurs in this function.
        inline void process_sample(float input, float *power_out = nullptr) noexcept
        {
            if (!valid_)
                return;
            const float *const a = alpha_.data();
            const float *const oma = one_minus_alpha_.data();
            const float *const b = beta_.data();
            const float *const omb = one_minus_beta_.data();
            const float *const wc = step_cos_.data();
            const float *const ws = step_sin_.data();
            float *const zc = zc_.data();
            float *const zs = zs_.data();
            float *const rc = rc_.data();
            float *const rs = rs_.data();
            float *const sc = smoothed_c_.data();
            float *const ss = smoothed_s_.data();

            for (std::size_t i = 0; i < count_; ++i)
            {
                const float scaled_input = a[i] * input;
                const float next_rc = oma[i] * rc[i] + scaled_input * zc[i];
                const float next_rs = oma[i] * rs[i] + scaled_input * zs[i];
                rc[i] = next_rc;
                rs[i] = next_rs;
                sc[i] = omb[i] * sc[i] + b[i] * next_rc;
                ss[i] = omb[i] * ss[i] + b[i] * next_rs;

                // Z <- Z * W. Keep real and imaginary parts in separate arrays.
                const float old_zc = zc[i];
                const float old_zs = zs[i];
                zc[i] = old_zc * wc[i] - old_zs * ws[i];
                zs[i] = old_zs * wc[i] + old_zc * ws[i];
                if (power_out)
                    power_out[i] = sc[i] * sc[i] + ss[i] * ss[i];
            }

            if (renormalize_period_ && ++samples_since_renormalize_ >= renormalize_period_)
            {
                renormalize_phasors();
                samples_since_renormalize_ = 0;
            }
        }

        // Interleaved frames: output[frame * size() + bin] is smoothed power.
        // `hop` selects one output frame every hop input samples; output must have
        // ceil(input_count / hop) * size() elements. The final partial hop is kept.
        void process_block(const float *input,
                           std::size_t input_count,
                           std::size_t hop,
                           float *output) noexcept
        {
            if (!valid_ || hop == 0 || !input || !output)
                return;
            std::size_t out_frame = 0;
            for (std::size_t frame = 0; frame < input_count; ++frame)
            {
                const bool emit = ((frame + 1) % hop == 0) || (frame + 1 == input_count);
                process_sample(input[frame], emit ? output + out_frame++ * count_ : nullptr);
            }
        }

        // Copy the current smoothed power or magnitude. Caller owns output storage.
        void copy_power(float *output) const noexcept
        {
            if (!valid_ || !output)
                return;
            for (std::size_t i = 0; i < count_; ++i)
                output[i] = smoothed_c_[i] * smoothed_c_[i] + smoothed_s_[i] * smoothed_s_[i];
        }

        void copy_magnitude(float *output) const noexcept
        {
            if (!valid_ || !output)
                return;
            for (std::size_t i = 0; i < count_; ++i)
                output[i] = std::sqrt(smoothed_c_[i] * smoothed_c_[i] + smoothed_s_[i] * smoothed_s_[i]);
        }

        void reset() noexcept
        {
            if (!valid_)
                return;
            for (std::size_t i = 0; i < count_; ++i)
            {
                zc_[i] = 1.0f;
                zs_[i] = 0.0f;
                rc_[i] = rs_[i] = smoothed_c_[i] = smoothed_s_[i] = 0.0f;
            }
            samples_since_renormalize_ = 0;
        }

    private:
        void renormalize_phasors() noexcept
        {
            for (std::size_t i = 0; i < count_; ++i)
            {
                const float norm2 = zc_[i] * zc_[i] + zs_[i] * zs_[i];
                const float scale = 1.0f / std::sqrt(norm2);
                zc_[i] *= scale;
                zs_[i] *= scale;
            }
        }

        std::size_t count_;
        bool valid_ = false;
        std::uint32_t renormalize_period_;
        std::uint32_t samples_since_renormalize_ = 0;
        std::vector<float> step_cos_, step_sin_;
        std::vector<float> alpha_, one_minus_alpha_, beta_, one_minus_beta_;
        std::vector<float> zc_, zs_, rc_, rs_, smoothed_c_, smoothed_s_;
    };

    // Portable tangent-rule tracking resonator bank. Structure-of-arrays storage
    // keeps the independent resonator lanes suitable for compiler SIMD vectorization.
    class TrackingResonatorBank
    {
    public:
        // Frequencies are in Hz. alpha, beta, gamma and power_reference_alpha
        // are coefficients in [0, 1]. threshold_db is relative to the smoothed
        // bank peak power. All input arrays are copied into owned storage.
        TrackingResonatorBank(const float *natural_frequencies,
                              const float *alpha,
                              const float *beta,
                              const float *gamma,
                              std::size_t count,
                              float sample_rate,
                              float threshold_db = -25.0f,
                              float power_reference_alpha = 0.01f,
                              std::uint32_t renormalize_period = 1024)
            : count_(count),
              sample_rate_(sample_rate),
              threshold_ratio_(std::pow(10.0f, threshold_db / 10.0f)),
              power_reference_alpha_(power_reference_alpha),
              renormalize_period_(renormalize_period),
              natural_wc_(count), natural_ws_(count),
              alpha_(count), one_minus_alpha_(count),
              beta_(count), one_minus_beta_(count),
              gamma_(count),
              zc_(count, 1.0f), zs_(count, 0.0f),
              wc_(count), ws_(count),
              rc_(count, 0.0f), rs_(count, 0.0f),
              smoothed_c_(count, 0.0f), smoothed_s_(count, 0.0f),
              previous_c_(count, 0.0f), previous_s_(count, 0.0f),
              power_(count, 0.0f)
        {
            if (!std::isfinite(sample_rate) || sample_rate <= 0.0f ||
                !std::isfinite(threshold_db) || !std::isfinite(threshold_ratio_) ||
                !std::isfinite(power_reference_alpha) || power_reference_alpha < 0.0f || power_reference_alpha > 1.0f ||
                (count && (!natural_frequencies || !alpha || !beta || !gamma)))
                return;

            for (std::size_t i = 0; i < count_; ++i)
            {
                if (!std::isfinite(natural_frequencies[i]) ||
                    !std::isfinite(alpha[i]) || !std::isfinite(beta[i]) || !std::isfinite(gamma[i]) ||
                    natural_frequencies[i] < 0.0f || natural_frequencies[i] > sample_rate * 0.5f ||
                    alpha[i] < 0.0f || alpha[i] > 1.0f ||
                    beta[i] < 0.0f || beta[i] > 1.0f ||
                    gamma[i] < 0.0f || gamma[i] > 1.0f)
                    return;
            }

            constexpr float two_pi = 6.2831853071795864769f;
            for (std::size_t i = 0; i < count_; ++i)
            {
                const float angle = -two_pi * natural_frequencies[i] / sample_rate_;
                natural_wc_[i] = wc_[i] = std::cos(angle);
                natural_ws_[i] = ws_[i] = std::sin(angle);
                alpha_[i] = alpha[i];
                one_minus_alpha_[i] = 1.0f - alpha[i];
                beta_[i] = beta[i];
                one_minus_beta_[i] = 1.0f - beta[i];
                gamma_[i] = gamma[i];
            }
            valid_ = true;
        }

        bool is_valid() const noexcept { return valid_; }
        std::size_t size() const noexcept { return valid_ ? count_ : 0; }
        float smoothed_peak_power() const noexcept { return valid_ ? power_reference_ : 0.0f; }

        // Update the relative power threshold from any thread. Returns false
        // when the dB value cannot be represented as a finite positive ratio.
        bool set_threshold_db(float threshold_db) noexcept
        {
            if (!std::isfinite(threshold_db))
                return false;
            const float ratio = std::pow(10.0f, threshold_db / 10.0f);
            if (!std::isfinite(ratio) || ratio <= 0.0f)
                return false;
            threshold_ratio_.store(ratio, std::memory_order_relaxed);
            return true;
        }

        // Return the current relative power threshold in dB.
        float threshold_db() const noexcept
        {
            return 10.0f * std::log10(threshold_ratio_.load(std::memory_order_relaxed));
        }

        // Process one input sample. If power_out is non-null, write smoothed
        // power for each resonator. No allocation occurs in this function.
        inline void process_sample(float input, float *power_out = nullptr) noexcept
        {
            if (!valid_)
                return;

            float max_power = 0.0f;
            for (std::size_t i = 0; i < count_; ++i)
            {
                const float scaled_input = alpha_[i] * input;
                const float next_rc = one_minus_alpha_[i] * rc_[i] + scaled_input * zc_[i];
                const float next_rs = one_minus_alpha_[i] * rs_[i] + scaled_input * zs_[i];
                rc_[i] = next_rc;
                rs_[i] = next_rs;
                const float next_c = one_minus_beta_[i] * smoothed_c_[i] + beta_[i] * next_rc;
                const float next_s = one_minus_beta_[i] * smoothed_s_[i] + beta_[i] * next_rs;
                smoothed_c_[i] = next_c;
                smoothed_s_[i] = next_s;

                const float p = next_c * next_c + next_s * next_s;
                power_[i] = p;
                if (p > max_power)
                    max_power = p;
            }

            // Smooth the maximum bank power before deciding which lanes track.
            power_reference_ = (1.0f - power_reference_alpha_) * power_reference_ + power_reference_alpha_ * max_power;
            if (power_reference_ < 1.0e-10f)
                power_reference_ = 1.0e-10f;
            if (power_reference_ > 0.25f)
                power_reference_ = 0.25f;
            tracking_power_threshold_ = std::fmax(1.0e-8f,
                                                  power_reference_ * threshold_ratio_.load(std::memory_order_relaxed));

            for (std::size_t i = 0; i < count_; ++i)
            {
                const float next_c = smoothed_c_[i];
                const float next_s = smoothed_s_[i];
                const float p = power_[i];
                // D = current * conjugate(previous). Normalize D and use its
                // imaginary component as sin(delta phase), as in the reference
                // tangent correction. The unit-real correction avoids atan2.
                const float dpc = next_c * previous_c_[i] + next_s * previous_s_[i];
                const float dps = next_s * previous_c_[i] - next_c * previous_s_[i];
                previous_c_[i] = next_c;
                previous_s_[i] = next_s;

                if (p >= tracking_power_threshold_)
                {
                    const float residual2 = dpc * dpc + dps * dps;
                    if (residual2 > 1.0e-20f && std::isfinite(residual2))
                    {
                        const float inv_residual = 1.0f / std::sqrt(residual2);
                        const float correction_s = -gamma_[i] * dps * inv_residual;
                        const float old_wc = wc_[i];
                        const float old_ws = ws_[i];
                        wc_[i] = old_wc - old_ws * correction_s;
                        ws_[i] = old_ws + old_wc * correction_s;
                    }
                    normalize_step(i);
                }
                else
                {
                    wc_[i] = natural_wc_[i];
                    ws_[i] = natural_ws_[i];
                }

                // Advance the oscillator using the newly adapted step.
                const float old_zc = zc_[i];
                const float old_zs = zs_[i];
                zc_[i] = old_zc * wc_[i] - old_zs * ws_[i];
                zs_[i] = old_zs * wc_[i] + old_zc * ws_[i];
                if (power_out)
                    power_out[i] = p;
            }

            if (renormalize_period_ && ++samples_since_renormalize_ >= renormalize_period_)
            {
                renormalize_phasors();
                samples_since_renormalize_ = 0;
            }
        }

        void process_block(const float *input,
                           std::size_t input_count,
                           std::size_t hop,
                           float *power_output) noexcept
        {
            if (!valid_ || hop == 0 || !input || !power_output)
                return;
            std::size_t out_frame = 0;
            for (std::size_t frame = 0; frame < input_count; ++frame)
            {
                const bool emit = ((frame + 1) % hop == 0) || (frame + 1 == input_count);
                process_sample(input[frame], emit ? power_output + out_frame++ * count_ : nullptr);
            }
        }

        void copy_power(float *output) const noexcept
        {
            if (!valid_ || !output)
                return;
            for (std::size_t i = 0; i < count_; ++i)
                output[i] = power_[i];
        }

        void copy_magnitude(float *output) const noexcept
        {
            if (!valid_ || !output)
                return;
            for (std::size_t i = 0; i < count_; ++i)
                output[i] = std::sqrt(power_[i]);
        }

        // Readout only: atan2 is intentionally kept out of the sample loop.
        void copy_frequencies(float *output) const noexcept
        {
            if (!valid_ || !output)
                return;
            constexpr float minus_sample_rate_over_two_pi = -0.15915494309189533577f;
            for (std::size_t i = 0; i < count_; ++i)
                output[i] = std::atan2(ws_[i], wc_[i]) * sample_rate_ * minus_sample_rate_over_two_pi;
        }

        void reset() noexcept
        {
            if (!valid_)
                return;
            for (std::size_t i = 0; i < count_; ++i)
            {
                zc_[i] = 1.0f;
                zs_[i] = 0.0f;
                wc_[i] = natural_wc_[i];
                ws_[i] = natural_ws_[i];
                rc_[i] = rs_[i] = smoothed_c_[i] = smoothed_s_[i] = 0.0f;
                previous_c_[i] = previous_s_[i] = power_[i] = 0.0f;
            }
            power_reference_ = 1.0e-4f;
            tracking_power_threshold_ = 1.0e-8f;
            samples_since_renormalize_ = 0;
        }

    private:
        void normalize_step(std::size_t i) noexcept
        {
            const float norm2 = wc_[i] * wc_[i] + ws_[i] * ws_[i];
            if (norm2 > 1.0e-20f && std::isfinite(norm2))
            {
                const float scale = 1.0f / std::sqrt(norm2);
                wc_[i] *= scale;
                ws_[i] *= scale;
            }
        }

        void renormalize_phasors() noexcept
        {
            for (std::size_t i = 0; i < count_; ++i)
            {
                const float norm2 = zc_[i] * zc_[i] + zs_[i] * zs_[i];
                if (norm2 > 1.0e-20f && std::isfinite(norm2))
                {
                    const float scale = 1.0f / std::sqrt(norm2);
                    zc_[i] *= scale;
                    zs_[i] *= scale;
                }
            }
        }

        std::size_t count_;
        float sample_rate_;
        std::atomic<float> threshold_ratio_;
        float power_reference_alpha_;
        float power_reference_ = 1.0e-4f;
        float tracking_power_threshold_ = 1.0e-8f;
        bool valid_ = false;
        std::uint32_t renormalize_period_;
        std::uint32_t samples_since_renormalize_ = 0;
        std::vector<float> natural_wc_, natural_ws_;
        std::vector<float> alpha_, one_minus_alpha_, beta_, one_minus_beta_, gamma_;
        std::vector<float> zc_, zs_, wc_, ws_;
        std::vector<float> rc_, rs_, smoothed_c_, smoothed_s_;
        std::vector<float> previous_c_, previous_s_, power_;
    };

} // namespace resonate
