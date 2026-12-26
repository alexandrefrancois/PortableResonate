/*
MIT License

Copyright(c) 2026 Alexandre R.J.Francois

Permission is hereby granted,
free of charge, to any person obtaining a copy of this software and associated documentation files(the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/ or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions :

The above copyright notice and this permission notice shall be included in all copies
or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS",
WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER
LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

#pragma once

// Portable fixed-frequency Resonate bank.
// The data layout is structure-of-arrays so optimizing compilers can vectorize
// the independent resonator lanes (including with WebAssembly SIMD).

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace resonate
{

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

} // namespace resonate
