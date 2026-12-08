// Rysk Accumulator intelligence view. Live on-chain & Rysk API telemetry.
(() => {
    let overviewData = null;
    let selectedVaultIdx = 0;
    let selectedMetric = 'tvl';
    let ledgerFilter = 'all';

    function fmtUsd(val, decimals = 0) {
        if (val == null || Number.isNaN(Number(val))) return '—';
        return '$' + Number(val).toLocaleString('en-US', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
        });
    }

    function fmtCompactUsd(val) {
        if (val == null || Number.isNaN(Number(val))) return '—';
        const n = Number(val);
        const abs = Math.abs(n);
        const sign = n < 0 ? '-' : '';
        if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
        if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
        return `${sign}$${abs.toFixed(2)}`;
    }

    function fmtPct(val, decimals = 1, signed = false) {
        if (val == null || Number.isNaN(Number(val))) return '—';
        const n = Number(val);
        const prefix = signed && n > 0 ? '+' : '';
        return `${prefix}${n.toFixed(decimals)}%`;
    }

    function fmtUtcDate(ts, withTime = false) {
        if (!ts) return '—';
        const d = new Date(ts * 1000);
        if (withTime) {
            return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
        }
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    }

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function activeVault() {
        if (!overviewData || !overviewData.accumulators || !overviewData.accumulators.length) return null;
        return overviewData.accumulators[selectedVaultIdx] || overviewData.accumulators[0];
    }

    function renderVaultSelector() {
        const tabs = document.getElementById('vault-selector-tabs');
        const pills = document.getElementById('vault-meta-pills');
        const list = (overviewData && overviewData.accumulators) || [];
        if (!list.length) {
            tabs.textContent = overviewData ? 'No live accumulators' : 'Unavailable';
            pills.innerHTML = '';
            return;
        }
        tabs.innerHTML = list.map((v, idx) => `
            <button class="tab-button ${idx === selectedVaultIdx ? 'active' : ''}" type="button" data-vault-idx="${idx}" aria-pressed="${idx === selectedVaultIdx}">
                ${esc(v.underlying)} Accumulator · $${esc(v.params.target_strike)} target
            </button>
        `).join('');
        tabs.querySelectorAll('button[data-vault-idx]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedVaultIdx = Number(btn.dataset.vaultIdx);
                renderSelectedVault();
            });
        });

        const v = activeVault();
        const blockPill = v.state.onchain_verified && v.state.block_number
            ? `<span class="vault-pill verified">On-chain verified · block <strong>${v.state.block_number.toLocaleString('en-US')}</strong></span>`
            : `<span class="vault-pill">API snapshot only</span>`;
        pills.innerHTML = `
            ${blockPill}
            <span class="vault-pill">${esc(v.chain_label)} · <strong>${v.params.period_days}d</strong> bi-weekly expiry</span>
            <span class="vault-pill">Floor <strong>${fmtPct(v.params.min_apr_floor, 0)} APR</strong> · Fee <strong>${fmtPct(v.params.performance_fee_pct, 0)}</strong> on premium</span>
        `;
    }

    function niceCeil(val) {
        if (val <= 0) return 10;
        const exp = Math.pow(10, Math.floor(Math.log10(val)));
        const frac = val / exp;
        const nice = frac <= 1 ? 1 : frac <= 1.2 ? 1.2 : frac <= 1.5 ? 1.5 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 3 ? 3 : frac <= 4 ? 4 : frac <= 5 ? 5 : frac <= 6 ? 6 : frac <= 8 ? 8 : 10;
        return nice * exp;
    }

    function fmtAxisUsd(val, decimals = 0) {
        if (val === 0) return '$0';
        const abs = Math.abs(val);
        if (abs >= 1e6) return `$${(val / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
        if (abs >= 1e3) return `$${(val / 1e3).toFixed(abs >= 1e4 ? 0 : 1).replace(/\.0$/, '')}k`;
        return fmtUsd(val, decimals);
    }

    function interpolateApr(curve, price) {
        if (!curve || !curve.length || price == null) return null;
        if (price <= curve[0][0]) return curve[0][1];
        if (price >= curve[curve.length - 1][0]) return curve[curve.length - 1][1];
        for (let i = 1; i < curve.length; i++) {
            const [x0, y0] = curve[i - 1];
            const [x1, y1] = curve[i];
            if (price >= x0 && price <= x1) {
                const t = x1 === x0 ? 0 : (price - x0) / (x1 - x0);
                return y0 + t * (y1 - y0);
            }
        }
        return null;
    }

    function renderOperatingRange(v) {
        const section = document.getElementById('accumulator-range');
        const rng = v.operating_range || {};
        if (!rng.available) {
            section.hidden = true;
            return;
        }
        section.hidden = false;

        const target = rng.target_price;
        const effEntry = rng.effective_entry;
        const spot = rng.spot_price;
        const ceiling = rng.pause_ceiling_price;
        const band = rng.pause_ceiling_band;
        const floorApr = rng.min_apr_floor;
        const candles = rng.candles || [];
        const aprCurve = rng.apr_curve || [];
        const markers = rng.write_markers || [];
        const u = v.underlying;

        // Zone pill
        const zonePill = document.getElementById('range-zone-pill');
        const zoneLabels = {
            normal: 'In Normal range',
            paused: 'Above 5% APR pause ceiling',
            exit: 'Below target price (conversion zone)',
            unknown: 'Spot unavailable',
        };
        zonePill.textContent = zoneLabels[rng.zone] || 'Operating range';
        zonePill.className = `range-zone-pill is-${rng.zone || 'normal'}`;

        document.getElementById('range-subtitle').textContent =
            `The ${u} Accumulator writes ${rng.period_days}-day puts inside this band: converts into ${u} at or below ${fmtUsd(target, 2)}, or pauses in USDC when yield drops under the ${fmtPct(floorApr, 0)} APR floor.`;

        // 3 summary tiles
        document.getElementById('range-lower-val').textContent = fmtUsd(target, 2);
        document.getElementById('range-lower-sub').textContent = effEntry != null
            ? `Effective entry ${fmtUsd(effEntry, 2)} after net premium`
            : `Converts locked USDC to ${u} -> Exit mode`;

        document.getElementById('range-spot-val').textContent = spot != null ? fmtUsd(spot, 2) : '—';
        if (spot != null && rng.pct_above_target != null) {
            const rel = rng.pct_above_target >= 0
                ? `${fmtPct(rng.pct_above_target, 1, true)} above target`
                : `${fmtPct(Math.abs(rng.pct_above_target), 1)} below target`;
            const aprNote = v.active_cycle.weighted_net_apr != null
                ? ` · ${fmtPct(v.active_cycle.weighted_net_apr, 1)} current net APR`
                : rng.fresh_net_apr_at_spot != null
                ? ` · est. ${fmtPct(rng.fresh_net_apr_at_spot, 1)} 14d APR`
                : '';
            document.getElementById('range-spot-sub').textContent = `${rel}${aprNote}`;
        } else {
            document.getElementById('range-spot-sub').textContent = 'Hyperliquid reference unavailable';
        }

        document.getElementById('range-upper-val').textContent = ceiling != null ? `~${fmtUsd(ceiling, 2)}` : '—';
        if (ceiling != null) {
            const headroom = rng.pct_to_pause != null
                ? (rng.pct_to_pause >= 0 ? `${fmtPct(rng.pct_to_pause, 1, true)} headroom` : `${fmtPct(Math.abs(rng.pct_to_pause), 1)} above ceiling`)
                : '';
            const ivLbl = rng.implied_vol_pct != null
                ? `${rng.iv_source === 'active_fill_iv' ? 'fill IV' : '30d RV'} ${rng.implied_vol_pct.toFixed(0)}%`
                : '';
            document.getElementById('range-upper-sub').textContent = [headroom, ivLbl].filter(Boolean).join(' · ') || 'Pauses in USDC above';
        } else {
            document.getElementById('range-upper-sub').textContent = 'Insufficient vol history';
        }

        // Default hover readout (avoids repeating the zone pill already shown beside the title)
        const readoutEl = document.getElementById('range-hover-readout');
        const defaultReadoutHtml = spot != null
            ? `Spot <strong>${fmtUsd(spot, 2)}</strong>${rng.fresh_net_apr_at_spot != null ? ` · est. <strong>${fmtPct(rng.fresh_net_apr_at_spot, 0)}</strong> fresh ${rng.period_days}d APR` : ''}`
            : 'Hover chart to inspect price &amp; est. 14d APR';
        readoutEl.innerHTML = defaultReadoutHtml;

        const stage = document.getElementById('range-bound-chart');
        if (candles.length < 2) {
            stage.innerHTML = '<p class="pace-empty">30-day price history temporarily unavailable.</p>';
            document.getElementById('range-footnote').textContent = '';
            return;
        }

        // Build crisp editorial SVG (880 x 272) with right callout gutter so zero labels touch the price path.
        const W = 880, H = 272;
        const padL = 56, padR = 166, padT = 18, padB = 34;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const plotRight = padL + plotW;
        const plotBottom = padT + plotH;

        const priceVals = candles.map(c => c[1]);
        if (spot != null) priceVals.push(spot);
        priceVals.push(target);
        if (effEntry != null) priceVals.push(effEntry);
        if (ceiling != null) priceVals.push(ceiling);
        if (band && band.high_price != null) priceVals.push(band.high_price);

        const rawMin = Math.min(...priceVals);
        const rawMax = Math.max(...priceVals);
        const padMin = Math.max(0, Math.min(rawMin, target * 0.88) - (rawMax - rawMin) * 0.08);
        const padMax = Math.max(rawMax, (ceiling || rawMax) * 1.07) + (rawMax - rawMin) * 0.06;

        // Clean $5 or $10 tick spacing
        const spanRaw = Math.max(1, padMax - padMin);
        const tickStep = spanRaw <= 25 ? 5 : spanRaw <= 60 ? 10 : spanRaw <= 150 ? 20 : niceCeil(spanRaw / 5);
        const yMin = Math.floor(padMin / tickStep) * tickStep;
        const yMax = Math.ceil(padMax / tickStep) * tickStep;
        const ySpan = Math.max(1e-6, yMax - yMin);

        const minT = candles[0][0];
        const maxT = Math.max(candles[candles.length - 1][0], minT + 1);
        const tSpan = maxT - minT;

        const xOf = t => padL + ((t - minT) / tSpan) * plotW;
        const yOf = p => plotBottom - ((p - yMin) / ySpan) * plotH;

        const yTarget = yOf(target);
        const yEff = effEntry != null ? yOf(effEntry) : null;
        const yPause = ceiling != null ? yOf(ceiling) : null;
        const yPauseLow = band && band.low_price != null ? yOf(band.low_price) : null;
        const yPauseHigh = band && band.high_price != null ? yOf(band.high_price) : null;

        // Horizontal Y grid ticks
        const yTicks = [];
        for (let vTick = yMin; vTick <= yMax + 1e-6; vTick += tickStep) {
            yTicks.push(vTick);
        }
        const yGridSvg = yTicks.map(vTick => {
            const y = yOf(vTick);
            return `
                <line x1="${padL}" y1="${y.toFixed(1)}" x2="${plotRight}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-opacity="0.65" stroke-width="1"/>
                <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--text-muted)" font-size="10.5" class="mono">$${Math.round(vTick)}</text>
            `;
        }).join('');

        // Zone shaded rectangles
        let zonesSvg = '';
        if (yPause != null) {
            // Paused zone (top -> yPause)
            zonesSvg += `<rect x="${padL}" y="${padT}" width="${plotW}" height="${Math.max(0, yPause - padT).toFixed(1)}" fill="var(--range-pause)" fill-opacity="0.10"/>`;
            // Subtle IV sensitivity band around pause ceiling (whisper-quiet so it never overpowers the 3 zones)
            if (yPauseHigh != null && yPauseLow != null) {
                const bandTop = Math.max(padT, Math.min(yPauseHigh, yPauseLow));
                const bandBot = Math.min(plotBottom, Math.max(yPauseHigh, yPauseLow));
                zonesSvg += `<rect x="${padL}" y="${bandTop.toFixed(1)}" width="${plotW}" height="${Math.max(0, bandBot - bandTop).toFixed(1)}" fill="var(--range-pause)" fill-opacity="0.055"/>`;
            }
            // Normal corridor (yPause -> yTarget)
            zonesSvg += `<rect x="${padL}" y="${yPause.toFixed(1)}" width="${plotW}" height="${Math.max(0, yTarget - yPause).toFixed(1)}" fill="var(--accent)" fill-opacity="0.09"/>`;
        } else {
            zonesSvg += `<rect x="${padL}" y="${padT}" width="${plotW}" height="${Math.max(0, yTarget - padT).toFixed(1)}" fill="var(--accent)" fill-opacity="0.09"/>`;
        }
        // Conversion / Exit zone (yTarget -> bottom)
        zonesSvg += `<rect x="${padL}" y="${yTarget.toFixed(1)}" width="${plotW}" height="${Math.max(0, plotBottom - yTarget).toFixed(1)}" fill="var(--range-exit)" fill-opacity="0.12"/>`;

        // Watermark zone tags inside left edge of plot (placed cleanly inside each zone)
        let zoneTagsSvg = '';
        if (yPause != null && (yPause - padT) >= 22) {
            zoneTagsSvg += `<text x="${padL + 8}" y="${(padT + 14).toFixed(1)}" fill="var(--range-pause-text)" font-size="9.5" font-weight="600" letter-spacing="0.06em">PAUSED ZONE · HOLDS USDC (&lt; ${fmtPct(floorApr, 0)} APR)</text>`;
        }
        const labelEndX = padL + 210;
        const leftSlice = candles.filter(([t]) => xOf(t) <= labelEndX).map(([, p]) => yOf(p));
        const topCandidateY = yPauseLow != null && (yTarget - yPauseLow) >= 26
            ? yPauseLow + 14
            : (yPause != null ? yPause + 15 : padT + 15);
        const botCandidateY = yTarget - 7;
        const minDist = yCand => leftSlice.length ? Math.min(...leftSlice.map(cy => Math.abs(cy - yCand))) : 999;
        const normalTagY = minDist(botCandidateY) >= minDist(topCandidateY) ? botCandidateY : topCandidateY;
        if ((yTarget - (yPause != null ? yPause : padT)) >= 32) {
            zoneTagsSvg += `<text x="${padL + 8}" y="${normalTagY.toFixed(1)}" fill="var(--accent)" font-size="9.5" font-weight="600" letter-spacing="0.06em">NORMAL RANGE · WRITES ${rng.period_days}D PUTS</text>`;
        }
        if ((plotBottom - yTarget) >= 22) {
            zoneTagsSvg += `<text x="${padL + 8}" y="${(plotBottom - 8).toFixed(1)}" fill="var(--range-exit-text)" font-size="9.5" font-weight="600" letter-spacing="0.06em">EXIT ZONE · CONVERTS TO ${esc(u)} AT ${fmtUsd(target, 0)}</text>`;
        }

        // Price polyline
        const polyPts = candles.map(([t, p]) => `${xOf(t).toFixed(1)},${yOf(p).toFixed(1)}`).join(' ');
        const lastCandle = candles[candles.length - 1];
        const lastX = xOf(lastCandle[0]);
        const lastY = yOf(lastCandle[1]);

        // Threshold lines
        let linesSvg = '';
        if (yPause != null) {
            linesSvg += `<line x1="${padL}" y1="${yPause.toFixed(1)}" x2="${plotRight}" y2="${yPause.toFixed(1)}" stroke="var(--range-pause)" stroke-width="1.6" stroke-dasharray="6 4"/>`;
        }
        linesSvg += `<line x1="${padL}" y1="${yTarget.toFixed(1)}" x2="${plotRight}" y2="${yTarget.toFixed(1)}" stroke="var(--range-exit)" stroke-width="1.8"/>`;
        if (yEff != null) {
            linesSvg += `<line x1="${padL}" y1="${yEff.toFixed(1)}" x2="${plotRight}" y2="${yEff.toFixed(1)}" stroke="var(--range-exit-text)" stroke-opacity="0.7" stroke-width="1.2" stroke-dasharray="2 3"/>`;
        }

        // Option write markers: clean pill badge lifted above nearby price peaks with a dashed vertical stem so text NEVER collides with the curve
        const markersSvg = markers
            .filter(m => m.timestamp >= minT && m.timestamp <= maxT)
            .map(m => {
                const mx = xOf(m.timestamp);
                const my = yOf(m.spot);
                const nearby = candles.filter(([t]) => Math.abs(t - m.timestamp) <= 5 * 86400);
                const localPeakP = nearby.length ? Math.max(...nearby.map(([, p]) => p)) : m.spot;
                const peakY = yOf(localPeakP);
                const labelTxt = `Sold ${fmtUtcDate(m.timestamp)} · ${fmtPct(m.net_apr_pct, 1)} APR`;
                const pillW = Math.max(122, labelTxt.length * 6.3 + 14);
                const pillH = 20;
                const pillY = Math.max(padT + 20, Math.min(peakY - 28, my - 30));
                const pillX = Math.max(padL + 6, Math.min(plotRight - pillW - 6, mx - pillW / 2));
                const stemEndY = pillY + pillH;
                return `
                    <line x1="${mx.toFixed(1)}" y1="${stemEndY.toFixed(1)}" x2="${mx.toFixed(1)}" y2="${(my - 5).toFixed(1)}" stroke="var(--accent)" stroke-opacity="0.55" stroke-width="1.1" stroke-dasharray="2 2"/>
                    <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.5" fill="var(--range-pill-bg)" stroke="var(--accent)" stroke-width="2.2"/>
                    <rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH}" rx="5" fill="var(--range-pill-bg)" fill-opacity="0.96" stroke="var(--accent)" stroke-opacity="0.55" stroke-width="1"/>
                    <text x="${(pillX + pillW / 2).toFixed(1)}" y="${(pillY + 13.5).toFixed(1)}" text-anchor="middle" fill="var(--text-primary)" font-size="10" font-weight="600" class="mono">${esc(labelTxt)}</text>
                `;
            }).join('');

        // Right-gutter labels with vertical collision avoidance (sorted top -> bottom)
        const rightLabels = [];
        if (yPause != null) {
            rightLabels.push({
                y: yPause,
                targetY: yPause,
                color: 'var(--range-pause-text)',
                title: `5% APR pause`,
                val: `~${fmtUsd(ceiling, 2)}`,
            });
        }
        rightLabels.push({
            y: lastY,
            targetY: lastY,
            color: 'var(--accent)',
            title: `${u} spot`,
            val: fmtUsd(lastCandle[1], 2),
            bold: true,
        });
        rightLabels.push({
            y: yTarget,
            targetY: yTarget,
            color: 'var(--range-exit-text)',
            title: `Converts (${u})`,
            val: fmtUsd(target, 2),
        });
        if (yEff != null) {
            rightLabels.push({
                y: yEff,
                targetY: yEff,
                color: 'var(--range-exit-text)',
                title: `Eff. entry`,
                val: fmtUsd(effEntry, 2),
                muted: true,
            });
        }

        rightLabels.sort((a, b) => a.targetY - b.targetY);
        const minGap = 25;
        for (let i = 1; i < rightLabels.length; i++) {
            if (rightLabels[i].y - rightLabels[i - 1].y < minGap) {
                rightLabels[i].y = rightLabels[i - 1].y + minGap;
            }
        }
        // Push back up from bottom if overflowed
        if (rightLabels.length && rightLabels[rightLabels.length - 1].y > plotBottom - 4) {
            rightLabels[rightLabels.length - 1].y = plotBottom - 4;
            for (let i = rightLabels.length - 2; i >= 0; i--) {
                if (rightLabels[i + 1].y - rightLabels[i].y < minGap) {
                    rightLabels[i].y = rightLabels[i + 1].y - minGap;
                }
            }
        }

        const rightLabelsSvg = rightLabels.map(lbl => {
            const connector = Math.abs(lbl.y - lbl.targetY) > 2
                ? `<path d="M${plotRight + 2} ${lbl.targetY.toFixed(1)} L${plotRight + 11} ${lbl.y.toFixed(1)}" stroke="${lbl.color}" stroke-opacity="0.65" stroke-width="1.1" fill="none"/>`
                : `<line x1="${plotRight + 2}" y1="${lbl.targetY.toFixed(1)}" x2="${plotRight + 11}" y2="${lbl.y.toFixed(1)}" stroke="${lbl.color}" stroke-opacity="0.65" stroke-width="1.1"/>`;
            return `
                ${connector}
                <text x="${plotRight + 15}" y="${(lbl.y - 1).toFixed(1)}" fill="${lbl.color}" opacity="${lbl.muted ? '0.88' : '1'}" font-size="10.5" font-weight="${lbl.bold ? '700' : '600'}">${esc(lbl.title)}</text>
                <text x="${plotRight + 15}" y="${(lbl.y + 11).toFixed(1)}" fill="${lbl.muted ? 'var(--text-secondary)' : 'var(--text-primary)'}" font-size="11" font-weight="${lbl.bold ? '700' : '600'}" class="mono">${esc(lbl.val)}</text>
            `;
        }).join('');

        // X-axis dates (5 evenly spaced)
        const dateTicks = [0, 0.25, 0.5, 0.75, 1].map(frac => {
            const t = Math.round(minT + frac * tSpan);
            const x = xOf(t);
            const anchor = frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle';
            return `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="${anchor}" fill="var(--text-muted)" font-size="10.5" class="mono">${fmtUtcDate(t)}</text>`;
        }).join('');

        stage.innerHTML = `
            <svg class="range-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(u)} 30-day price path between ${fmtUsd(target, 2)} conversion floor and ${ceiling ? fmtUsd(ceiling, 2) : 'upper'} 5% APR pause ceiling">
                ${zonesSvg}
                ${yGridSvg}
                ${zoneTagsSvg}
                ${linesSvg}
                <polyline fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="${polyPts}"/>
                ${markersSvg}
                <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="7.5" fill="var(--accent)" fill-opacity="0.18"/>
                <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="4" fill="var(--accent)" stroke="var(--range-pill-bg)" stroke-width="1.6"/>
                ${rightLabelsSvg}
                ${dateTicks}
                <g id="range-hover-layer" style="display:none;pointer-events:none">
                    <line id="range-hover-line" x1="0" y1="${padT}" x2="0" y2="${plotBottom}" stroke="var(--text-primary)" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="3 3"/>
                    <circle id="range-hover-dot" cx="0" cy="0" r="4.5" fill="var(--text-primary)" stroke="var(--range-pill-bg)" stroke-width="1.8"/>
                </g>
                <rect id="range-hit-area" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>
            </svg>
        `;

        // Interactive hover/touch inspection
        const svg = stage.querySelector('svg');
        const hit = svg.getElementById('range-hit-area');
        const hoverLayer = svg.getElementById('range-hover-layer');
        const hoverLine = svg.getElementById('range-hover-line');
        const hoverDot = svg.getElementById('range-hover-dot');

        const inspectAtClientX = clientX => {
            const rect = svg.getBoundingClientRect();
            if (!rect.width) return;
            const svgX = ((clientX - rect.left) / rect.width) * W;
            const clampedX = Math.max(padL, Math.min(plotRight, svgX));
            const targetT = minT + ((clampedX - padL) / plotW) * tSpan;
            let best = candles[0];
            let bestDiff = Math.abs(best[0] - targetT);
            for (let i = 1; i < candles.length; i++) {
                const diff = Math.abs(candles[i][0] - targetT);
                if (diff < bestDiff) {
                    best = candles[i];
                    bestDiff = diff;
                }
            }
            const cx = xOf(best[0]);
            const cy = yOf(best[1]);
            hoverLine.setAttribute('x1', cx.toFixed(1));
            hoverLine.setAttribute('x2', cx.toFixed(1));
            hoverDot.setAttribute('cx', cx.toFixed(1));
            hoverDot.setAttribute('cy', cy.toFixed(1));
            hoverLayer.style.display = '';

            const p = best[1];
            const estApr = interpolateApr(aprCurve, p);
            const z = p <= target ? 'Exit zone' : (ceiling && p >= ceiling ? 'Paused zone' : 'Normal range');
            const aprText = estApr != null ? ` · est. <strong>${estApr < 5 ? '<5%' : fmtPct(estApr, 0)}</strong> ${rng.period_days}d APR` : '';
            readoutEl.innerHTML = `${fmtUtcDate(best[0], true).slice(0, 16)} · <strong>${fmtUsd(p, 2)}</strong> · ${z}${aprText}`;
        };

        hit.addEventListener('pointermove', e => inspectAtClientX(e.clientX));
        hit.addEventListener('pointerdown', e => inspectAtClientX(e.clientX));
        hit.addEventListener('pointerleave', () => {
            hoverLayer.style.display = 'none';
            readoutEl.innerHTML = defaultReadoutHtml;
        });

        // Footnote explaining exact Black-Scholes pause ceiling & IV band transparently
        const footnote = document.getElementById('range-footnote');
        if (ceiling != null && rng.implied_vol_pct != null) {
            const ivDesc = rng.iv_source === 'active_fill_iv'
                ? `calibrated to this cycle's ${rng.implied_vol_pct.toFixed(1)}% fill implied volatility`
                : `using 30-day realized volatility (${rng.implied_vol_pct.toFixed(1)}%)`;
            const bandDesc = band && band.low_price != null && band.high_price != null
                ? ` Shaded upper band shows ±20 vol pts sensitivity (${fmtUsd(band.low_price, 2)}–${fmtUsd(band.high_price, 2)}).`
                : '';
            footnote.textContent = `Pause ceiling estimates the ${u} spot price where a fresh ${rng.period_days}-day ${fmtUsd(target, 0)} put yields the ${fmtPct(floorApr, 0)} net APR floor after Rysk's ${fmtPct(rng.fee_rate_pct, 0)} fee, ${ivDesc}.${bandDesc}`;
        } else {
            footnote.textContent = `30-day Hyperliquid reference price relative to the ${fmtUsd(target, 2)} target price.`;
        }
    }

    function renderSeriesChart(v) {
        const chart = document.getElementById('vault-series-chart');
        const reading = document.getElementById('vault-series-reading');
        let pts = [];
        let label = '';
        let fmtAxis = x => fmtAxisUsd(x);

        if (selectedMetric === 'tvl') {
            pts = (v.series.tvl || []).map(p => ({ t: p.timestamp, y: p.tvl_usdc }));
            if (pts.length && overviewData && overviewData.fetched_at > pts[pts.length - 1].t) {
                pts.push({ t: overviewData.fetched_at, y: v.capital.active_tvl_usdc, carry: true });
            }
            label = 'Vault capital (USDC)';
            fmtAxis = x => fmtAxisUsd(x);
        } else if (selectedMetric === 'premium') {
            pts = (v.series.premium || []).map(p => ({ t: p.timestamp, y: p.cum_net_premium }));
            if (pts.length && overviewData && overviewData.fetched_at > pts[pts.length - 1].t) {
                pts.push({ t: overviewData.fetched_at, y: pts[pts.length - 1].y, carry: true });
            }
            label = 'Cumulative net option premium (USDC)';
            fmtAxis = x => fmtAxisUsd(x);
        } else {
            pts = (v.series.pps || []).map(p => ({ t: p.timestamp, y: p.usd_per_share }));
            if (v.state.implied_nav_per_share != null && pts.length) {
                pts.push({ t: overviewData.fetched_at, y: v.state.implied_nav_per_share });
            }
            label = 'Share price (USD)';
            fmtAxis = x => fmtUsd(x, 2);
        }

        if (pts.length < 2) {
            chart.innerHTML = '<p class="pace-empty">Waiting for additional Friday snapshots to plot this curve.</p>';
            reading.textContent = 'More points appear automatically as Friday rolls and option sales settle.';
            return;
        }

        const ys = pts.map(p => p.y);
        const minY = selectedMetric === 'pps' ? Math.floor(Math.min(...ys) * 10) / 10 : 0;
        const maxY = selectedMetric === 'pps'
            ? Math.ceil(Math.max(...ys) * 10) / 10
            : niceCeil(Math.max(...ys) * 1.04);
        const spanY = Math.max(1e-6, maxY - minY);
        const minT = pts[0].t;
        const maxT = Math.max(pts[pts.length - 1].t, minT + 1);
        const spanT = maxT - minT;
        const padLeft = 6;
        const padRight = 10;
        const plotW = 600 - padLeft - padRight;

        const coords = pts.map(p => {
            const x = padLeft + ((p.t - minT) / spanT) * plotW;
            const y = 124 - ((p.y - minY) / spanY) * 116;
            return `${x.toFixed(2)},${y.toFixed(2)}`;
        });
        const polyLine = coords.join(' ');
        const firstX = coords[0].split(',')[0];
        const lastX = coords[coords.length - 1].split(',')[0];
        const fillPoints = `${firstX},124 ${polyLine} ${lastX},124`;
        const dots = pts.map((p, i) => {
            const [x, y] = coords[i].split(',');
            return `<circle cx="${x}" cy="${y}" r="${p.carry ? '3.5' : '2.8'}" fill="var(--accent)"/>`;
        }).join('');
        const midT = Math.round((minT + maxT) / 2);

        chart.innerHTML = `
            <div class="pace-legend"><span>${esc(label)}</span></div>
            <div class="pace-plot" role="img" aria-label="${esc(label)} from ${fmtAxis(pts[0].y)} to ${fmtAxis(pts[pts.length - 1].y)}">
                <div class="pace-axis" aria-hidden="true">
                    <span>${esc(fmtAxis(maxY))}</span>
                    <span>${esc(fmtAxis((maxY + minY) / 2))}</span>
                    <span>${esc(fmtAxis(minY))}</span>
                </div>
                <svg viewBox="0 0 600 130" preserveAspectRatio="none" aria-hidden="true">
                    <path class="pace-rule" d="M0 8 H600 M0 66 H600 M0 124 H600"/>
                    <polygon class="pace-fill" points="${fillPoints}"/>
                    <polyline class="pace-current" points="${polyLine}"/>
                    ${dots}
                </svg>
            </div>
            <div class="pace-dates">
                <span>${fmtUtcDate(minT)}</span>
                <span>${fmtUtcDate(midT)}</span>
                <span>${fmtUtcDate(maxT)}</span>
            </div>
        `;

        if (selectedMetric === 'tvl') {
            reading.textContent = `${fmtUsd(v.capital.locked_usdc, 2)} locked backing open options and ${fmtUsd(v.capital.idle_usdc, 2)} unsold USDC. Pending Friday deposits are counted separately.`;
        } else if (selectedMetric === 'premium') {
            reading.textContent = `Accumulator has earned ${fmtUsd(v.economics.cumulative_net_premium_usdc, 2)} net premium across ${v.economics.total_option_writes} fills (${fmtUsd(v.economics.cumulative_gross_premium_usdc, 2)} gross before Rysk's 10% fee).`;
        } else {
            const epPps = v.state.usd_per_share != null ? fmtUsd(v.state.usd_per_share, 4) : '—';
            const navPps = v.state.implied_nav_per_share != null ? fmtUsd(v.state.implied_nav_per_share, 4) : '—';
            const gain = (v.state.usd_per_share && v.state.implied_nav_per_share)
                ? fmtPct(((v.state.implied_nav_per_share / v.state.usd_per_share) - 1) * 100, 2, true)
                : '—';
            reading.textContent = `Current estimated share price is ${navPps} (vault capital / shares). Official share price updates every Friday at 08:00 UTC (last Friday: ${epPps}, ${gain}).`;
        }
    }

    function renderLedger(v) {
        const body = document.getElementById('vault-ledger-body');
        const rows = (v.ledger || []).filter(ev => ledgerFilter === 'all' || ev.action === ledgerFilter);
        if (!rows.length) {
            body.innerHTML = '<tr><td colspan="7" class="empty-state">No events match this filter yet.</td></tr>';
            return;
        }
        const eventNames = {
            OPTION_OPENED: 'Option sold', EPOCH: 'Friday roll', SETTLE: 'Settlement', INITIATE_WITHDRAW: 'Withdrawal queued',
        };
        const badgeClass = act => act === 'OPTION_OPENED' ? 'write' : act === 'EPOCH' ? 'epoch' : act === 'INITIATE_WITHDRAW' ? 'withdraw' : '';
        body.innerHTML = rows.map(ev => {
            let details = '';
            if (ev.action === 'OPTION_OPENED') {
                details = `Sold ${Number(ev.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)} $${ev.strike} puts (${fmtCompactUsd(ev.notional)} locked)`;
            } else if (ev.action === 'EPOCH' || ev.action === 'SETTLE') {
                details = `Vault capital ${fmtUsd(ev.tvl_usdc, 2)}`;
            } else if (ev.action === 'INITIATE_WITHDRAW') {
                details = 'Queued for Friday processing';
            } else {
                details = esc(ev.action);
            }
            const txCell = ev.tx_hash
                ? `<a href="${esc(v.explorer_tx_base + ev.tx_hash)}" target="_blank" rel="noopener noreferrer">${esc(ev.tx_hash.slice(0, 8))}… ↗</a>`
                : '—';
            return `
                <tr>
                    <td class="ledger-time">${fmtUtcDate(ev.timestamp, true)}</td>
                    <td class="ledger-epoch">Ep ${ev.epoch}</td>
                    <td class="ledger-event"><span class="event-badge ${badgeClass(ev.action)}">${esc(eventNames[ev.action] || ev.action)}</span></td>
                    <td class="ledger-details">${details}</td>
                    <td class="num ledger-premium">${ev.net_premium != null ? `<span>Net premium </span>${fmtUsd(ev.net_premium, 2)}` : '—'}</td>
                    <td class="num ledger-apr">${ev.apr != null ? `<span>Net APR </span>${fmtPct(ev.apr, 2)}` : '—'}</td>
                    <td class="ledger-tx">${txCell}</td>
                </tr>
            `;
        }).join('');
    }

    function renderSelectedVault() {
        renderVaultSelector();
        const v = activeVault();
        for (const section of document.querySelectorAll('#vault-hero, #accumulator-range, #vault-analytics, #vault-ledger')) {
            section.hidden = !v;
        }
        if (!v) return;

        const cap = v.capital;
        const cyc = v.active_cycle;
        const econ = v.economics;

        document.getElementById('vault-epoch-badge').textContent = `Epoch ${v.state.epoch}`;

        const hasCapacity = cap.deposit_cap_usdc > 0 && cap.pending_deposits_usdc != null;
        document.querySelector('.vault-cap-track').hidden = !hasCapacity;
        const committed = hasCapacity ? cap.active_tvl_usdc + cap.pending_deposits_usdc : null;
        const activePct = Math.min(100, cap.cap_active_pct || 0);
        const pendingPct = hasCapacity
            ? Math.min(100 - activePct, cap.pending_deposits_usdc / cap.deposit_cap_usdc * 100)
            : 0;
        document.getElementById('cap-seg-active').style.width = `${activePct}%`;
        document.getElementById('cap-seg-pending').style.width = `${pendingPct}%`;
        document.getElementById('vault-cap-label-left').textContent = hasCapacity
            ? `${fmtPct(cap.cap_committed_pct, 1)} committed` : 'Cap unavailable';
        document.getElementById('vault-cap-label-right').textContent = `${fmtCompactUsd(cap.deposit_cap_usdc)} cap`;
        document.getElementById('cap-legend-active').textContent = fmtCompactUsd(cap.active_tvl_usdc);
        document.getElementById('cap-legend-pending').textContent = fmtCompactUsd(cap.pending_deposits_usdc);
        document.getElementById('cap-legend-remaining').textContent = hasCapacity
            ? fmtCompactUsd(Math.max(0, cap.deposit_cap_usdc - committed)) : '—';

        // Left metric switcher values
        document.getElementById('kpi-active-tvl').textContent = fmtCompactUsd(cap.active_tvl_usdc);
        document.getElementById('kpi-active-tvl-sub').textContent = `${fmtPct(cap.utilization_pct, 1)} locked · ${fmtUsd(cap.idle_usdc, 0)} unsold`;
        document.getElementById('kpi-cum-premium').textContent = fmtCompactUsd(econ.cumulative_net_premium_usdc);
        document.getElementById('kpi-cum-premium-sub').textContent = `${econ.total_option_writes} sales · net of 10% fee`;
        document.getElementById('kpi-nav-share').textContent = v.state.implied_nav_per_share != null ? fmtUsd(v.state.implied_nav_per_share, 2) : '—';
        document.getElementById('kpi-nav-share-sub').textContent = v.state.usd_per_share != null ? `Last Friday ${fmtUsd(v.state.usd_per_share, 2)}` : 'Set every Friday';

        renderSeriesChart(v);

        // Right dark-green hero card — ANNUALIZED NET APR IS ALWAYS THE HERO NUMBER
        const modeBadge = document.getElementById('cycle-mode-badge');
        modeBadge.textContent = { normal: 'Normal mode', paused: 'Paused mode', exit: 'Exit mode' }[v.state.vault_mode_tone] || v.state.vault_mode;
        modeBadge.className = `cycle-mode-badge is-${v.state.vault_mode_tone}`;

        const hasOpenPuts = cyc.open_contracts > 0;
        const cycleNotional = cyc.fills?.reduce((sum, fill) => sum + fill.notional, 0) ?? cyc.open_notional;
        const heroAprEl = document.getElementById('hero-cycle-apr');
        const heroYieldEl = document.getElementById('hero-cycle-yield');
        const heroGrossEl = document.getElementById('hero-cycle-gross');

        if (cyc.weighted_net_apr != null) {
            heroAprEl.textContent = fmtPct(cyc.weighted_net_apr, 1);
            heroYieldEl.textContent = `${fmtPct(cyc.cycle_yield_pct, 2, true)} this ${v.params.period_days}d period · ${fmtUsd(cyc.net_premium_usdc, 2)} net premium`;
            heroGrossEl.textContent = `${fmtPct(cyc.weighted_gross_apr, 1)} gross APR before ${fmtPct(v.params.performance_fee_pct, 0)} Rysk fee on ${fmtUsd(cycleNotional)} locked`;
        } else if (v.state.vault_mode_tone === 'exit') {
            heroAprEl.textContent = 'Exit';
            heroYieldEl.textContent = `Exercised into ${v.underlying} · immediate withdrawal open`;
            heroGrossEl.textContent = 'New deposits are closed in Exit mode';
        } else if (v.state.vault_mode_tone === 'paused') {
            heroAprEl.textContent = 'Paused';
            heroYieldEl.textContent = `Below ${fmtPct(v.params.min_apr_floor, 0)} APR floor · USDC stays USDC`;
            heroGrossEl.textContent = 'Checks daily to resume writing; daily withdrawals open';
        } else {
            heroAprEl.textContent = '—';
            heroYieldEl.textContent = hasOpenPuts ? 'Waiting for fill data' : 'No open options this cycle';
            heroGrossEl.textContent = '';
        }

        document.getElementById('hero-expiry').textContent = fmtUtcDate(cyc.expiry);
        document.getElementById('hero-expiry-sub').textContent = cyc.expiry
            ? `${fmtUtcDate(cyc.expiry, true).slice(11)} · ${cyc.dte_days > 0 ? Number(cyc.dte_days.toFixed(1)) + ' days left' : 'Awaiting settlement'}` : '';
        document.getElementById('hero-strike-spot').textContent = hasOpenPuts
            ? `${fmtUsd(cyc.strike, 2)} / ${fmtUsd(cyc.spot_price, 2)}`
            : `${fmtUsd(v.params.target_strike, 2)} / ${fmtUsd(cyc.spot_price, 2)}`;
        document.getElementById('hero-cushion-sub').textContent = cyc.otm_cushion_pct == null
            ? 'Reference price unavailable'
            : cyc.otm_cushion_pct === 0 ? 'Spot equals the target price'
            : cyc.in_the_money
            ? `Spot is ${fmtPct(Math.abs(cyc.otm_cushion_pct), 2)} below target (would exercise)`
            : `Target is ${fmtPct(Math.abs(cyc.otm_cushion_pct), 2)} below spot`;
        document.getElementById('hero-breakeven').textContent = fmtUsd(cyc.breakeven_price, 2);
        document.getElementById('hero-breakeven-sub').textContent = cyc.net_premium_per_unit != null
            ? `Target price less ${fmtUsd(cyc.net_premium_per_unit, 2)} net premium per ${v.underlying}` : '';
        document.getElementById('hero-open-book').textContent = hasOpenPuts
            ? `${cyc.open_contracts.toLocaleString('en-US')} ${v.underlying}` : '—';
        document.getElementById('hero-open-book-sub').textContent = hasOpenPuts
            ? `${fmtPct(cap.utilization_pct)} of vault capital locked` : '';

        document.getElementById('vault-app-link').href = v.app_url;
        document.getElementById('vault-explorer-link').href = v.explorer_url;

        // New Range-Bound Operating Range chart
        renderOperatingRange(v);

        // Open position & RFQ counterparties
        const posBox = document.getElementById('vault-open-position-box');
        posBox.textContent = v.positions?.length
            ? v.positions.map(p => `${p.contracts.toLocaleString('en-US')} ${v.underlying} options at ${fmtUsd(p.strike, 2)} target · ${fmtUtcDate(p.expiry)} expiry`).join(' / ')
            : 'No open options.';

        const mmEl = document.getElementById('vault-mm-breakdown');
        if (v.counterparties && v.counterparties.length) {
            mmEl.innerHTML = v.counterparties.map(mm => `
                <div class="usage-row">
                    <div><span><code>${esc(mm.short_account)}</code></span><strong>${Number(mm.contracts).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${esc(v.underlying)}</strong></div>
                    <div class="usage-track" aria-hidden="true"><span style="width:${Math.min(100, mm.share_pct)}%"></span></div>
                    <small>${fmtPct(mm.share_pct, 1)} of contracts · ${fmtCompactUsd(mm.notional)} locked</small>
                </div>
            `).join('');
        } else {
            mmEl.innerHTML = '<p class="usage-empty">No open market-maker allocations.</p>';
        }

        // Manual CSP benchmark
        const bm = v.manual_benchmark || {};
        const bmBox = document.getElementById('vault-benchmark-box');
        if (bm.available) {
            const spreadTxt = bm.spread_vs_manual_pp != null
                ? ` (${bm.spread_vs_manual_pp >= 0 ? '+' : ''}${bm.spread_vs_manual_pp.toFixed(1)} pp vs manual)`
                : '';
            bmBox.innerHTML = `
                <strong>${fmtPct(bm.weighted_apr)} weighted APR</strong> · ${fmtPct(bm.median_apr)} median${esc(spreadTxt)}<br>
                ${bm.trade_count.toLocaleString('en-US')} manual ${esc(v.underlying)} puts over ${bm.window_days} days · ${fmtCompactUsd(bm.total_notional)} notional.
                Strikes and expiries vary.
            `;
        } else {
            bmBox.textContent = `No recent manual ${v.underlying} put sales available for comparison.`;
        }

        // Weekly cycle queue & Rysk fee economics
        document.getElementById('econ-pending-in').textContent = cap.pending_deposits_usdc != null ? '+' + fmtUsd(cap.pending_deposits_usdc, 2) : '—';
        document.getElementById('econ-pending-out').textContent = cap.pending_withdrawals_usdc != null
            ? `-${fmtUsd(cap.pending_withdrawals_usdc, 2)} (${Number(cap.pending_withdrawals_shares).toFixed(1)} sh)`
            : '—';
        document.getElementById('econ-free-usdc').textContent = fmtUsd(cap.idle_usdc, 2);
        const netFlowEl = document.getElementById('econ-net-flow');
        if (cap.net_queued_flow_usdc != null) {
            netFlowEl.textContent = (cap.net_queued_flow_usdc >= 0 ? '+' : '-') + fmtUsd(Math.abs(cap.net_queued_flow_usdc), 2);
            netFlowEl.className = cap.net_queued_flow_usdc >= 0 ? 'pos' : 'neg';
        } else {
            netFlowEl.textContent = '—';
            netFlowEl.className = '';
        }
        const cycleFeeTxt = cyc.fill_count ? fmtUsd(cyc.protocol_fee_usdc, 2) : '—';
        document.getElementById('econ-fees-combined').textContent = `${fmtUsd(econ.cumulative_protocol_fees_usdc, 2)} / ${cycleFeeTxt}`;
        document.getElementById('econ-apr-floor').textContent = `${fmtPct(v.params.min_apr_floor, 0)} APR (pauses below)`;

        renderLedger(v);
    }

    function renderStatusBar(error = false) {
        const bar = document.getElementById('vault-status-bar');
        const ts = overviewData ? fmtUtcDate(overviewData.fetched_at, true) : null;
        bar.className = `protocol-status${error || overviewData?.stale ? ' is-stale' : ''}`;
        bar.replaceChildren();
        const span = document.createElement('span');
        if (error) {
            span.textContent = ts ? `Refresh failed. Showing data from ${ts}.` : 'Accumulator data is unavailable.';
        } else {
            span.textContent = `${overviewData.stale ? 'Cached snapshot' : 'Updated'} ${ts}`;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'text-action';
        btn.textContent = error ? 'Try again' : 'Refresh data';
        btn.addEventListener('click', () => loadVaults(true));
        bar.append(span, btn);
    }

    async function loadVaults(forceRefresh = false) {
        const bar = document.getElementById('vault-status-bar');
        bar.textContent = 'Loading accumulator data…';
        try {
            const resp = await fetch(`/api/accumulator/overview?scope=accumulators${forceRefresh ? '&refresh=1' : ''}`, { cache: 'no-store' });
            const json = await resp.json();
            if (!resp.ok || !json.success) throw new Error(json.error || 'Failed to load accumulator');
            const previousAddress = activeVault()?.address;
            overviewData = json;
            selectedVaultIdx = Math.max(0, json.accumulators.findIndex(v => v.address === previousAddress));
            renderStatusBar();
            renderSelectedVault();
        } catch (err) {
            renderStatusBar(true);
            if (!overviewData) renderSelectedVault();
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('#vault-series-kpis button[data-vault-metric]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedMetric = btn.dataset.vaultMetric;
                document.querySelectorAll('#vault-series-kpis button').forEach(b => {
                    b.setAttribute('aria-pressed', String(b === btn));
                });
                const v = activeVault();
                if (v) renderSeriesChart(v);
            });
        });

        document.querySelectorAll('#ledger-filter-tabs button[data-ledger-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                ledgerFilter = btn.dataset.ledgerFilter;
                document.querySelectorAll('#ledger-filter-tabs button').forEach(b => {
                    b.classList.toggle('active', b === btn);
                    b.setAttribute('aria-pressed', String(b === btn));
                });
                const v = activeVault();
                if (v) renderLedger(v);
            });
        });

        loadVaults(false);
    });
})();
