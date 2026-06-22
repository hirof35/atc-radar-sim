import type { AircraftState } from './types';

export class RadarSimulator {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private aircrafts: AircraftState[] = [];
    private selectedAircraft: AircraftState | null = null;
    private animationFrameId: number | null = null;

    // レーダースイープ用のプロパティ
    private sweepAngle: number = 0; 
    private readonly SWEEP_SPEED: number = 1.2;    // ビームの回転速度（度/フレーム）
    private readonly DECAY_RATE: number = 0.012;   // ビーム通過後の輝度減衰率

    // STCA（衝突警告）のしきい値
    private readonly CONFLICT_DISTANCE: number = 40; // 水平警告距離 (ピクセル)
    private readonly CONFLICT_ALTITUDE: number = 10; // 垂直警告高度差 (FL10 = 1,000ft分)
    private readonly BLINK_INTERVAL: number = 250;   // 警告の点滅速度 (ミリ秒)

    // UIへ航空機の選択変更を通知するためのコールバック
    public onSelectionChanged: (ac: AircraftState | null) => void = () => {};

    constructor(canvasId: string) {
        this.canvas = document.getElementById(canvasId) as HTMLCanvasElement;
        this.ctx = this.canvas.getContext('2d')!;
        
        // テスト用の初期航空機データ
        this.aircrafts = [
            { callsign: 'JAL456', x: 250, y: 350, altitude: 280, speed: 300, heading: 45, targetAltitude: 280, targetHeading: 45, isConflict: false, lastConflictTime: 0 },
            { callsign: 'ANA123', x: 550, y: 400, altitude: 180, speed: 280, heading: 270, targetAltitude: 180, targetHeading: 270, isConflict: false, lastConflictTime: 0 },
            { callsign: 'CAL555', x: 300, y: 220, altitude: 240, speed: 320, heading: 140, targetAltitude: 240, targetHeading: 140, isConflict: false, lastConflictTime: 0 },
            { callsign: 'TPA777', x: 340, y: 260, altitude: 245, speed: 310, heading: 320, targetAltitude: 245, targetHeading: 320, isConflict: false, lastConflictTime: 0 }
        ];

        // マウスクリックイベントの設定
        this.canvas.addEventListener('click', (e) => this.handleCanvasClick(e));
    }

    // シミュレーション開始
    public start() {
        const loop = (timestamp: number) => {
            this.update(timestamp);
            this.draw(timestamp);
            this.animationFrameId = requestAnimationFrame(loop);
        };
        this.animationFrameId = requestAnimationFrame(loop);
    }

    // シミュレーション停止
    public stop() {
        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
        }
    }

    // 外部（UI）から選択中の機体にコマンドを発行する
    public issueCommand(type: 'H' | 'A', value: number) {
        if (!this.selectedAircraft) return;

        if (type === 'H') {
            this.selectedAircraft.targetHeading = (value % 360 + 360) % 360; // 0〜359度に丸める
        } else if (type === 'A') {
            this.selectedAircraft.targetAltitude = value;
        }
        // UI側のテキストを即座に更新させるためコールバックを再トリガー
        this.onSelectionChanged(this.selectedAircraft);
    }

    // キャンバスクリック時の航空機判定
    private handleCanvasClick(event: MouseEvent) {
        const rect = this.canvas.getBoundingClientRect();
        const mouseX = event.clientX - rect.left;
        const mouseY = event.clientY - rect.top;

        let clickedAc: AircraftState | null = null;

        // 各航空機との距離を計算（半径20ピクセル以内なら選択とみなす）
        for (const ac of this.aircrafts) {
            const dist = Math.hypot(ac.x - mouseX, ac.y - mouseY);
            if (dist < 20) {
                clickedAc = ac;
                break;
            }
        }

        this.selectedAircraft = clickedAc;
        this.onSelectionChanged(this.selectedAircraft);
    }

    // 状態更新ロジック
    private update(timestamp: number) {
        const dt = 0.1; // 1フレームあたりの時間進行係数

        // 1. レーダースイープ角度の更新
        this.sweepAngle = (this.sweepAngle + this.SWEEP_SPEED) % 360;

        // 2. 航空機の移動とコマンド追従計算
        this.aircrafts.forEach(ac => {
            // 高度（Altitude）を目標値に近づける
            if (ac.altitude < ac.targetAltitude) {
                ac.altitude = Math.min(ac.targetAltitude, ac.altitude + 0.4 * dt);
            } else if (ac.altitude > ac.targetAltitude) {
                ac.altitude = Math.max(ac.targetAltitude, ac.altitude - 0.4 * dt);
            }

            // 機首方位（Heading）を目標値に近づける（最短ルート旋回）
            if (ac.heading !== ac.targetHeading) {
                let diff = ac.targetHeading - ac.heading;
                while (diff < -180) diff += 360;
                while (diff > 180) diff -= 360;

                const turnSpeed = 1.2 * dt;
                if (Math.abs(diff) <= turnSpeed) {
                    ac.heading = ac.targetHeading;
                } else {
                    ac.heading += Math.sign(diff) * turnSpeed;
                    ac.heading = (ac.heading + 360) % 360;
                }
            }

            // 位置（X, Y）の更新
            const angle = (ac.heading - 90) * (Math.PI / 180); // 0度が真上を向くように調整
            const velocity = ac.speed * 0.005;
            ac.x += Math.cos(angle) * velocity * dt;
            ac.y += Math.sin(angle) * velocity * dt;

            // 画面外に出た場合の簡易的な折り返し
            if (ac.x < 0) ac.x = this.canvas.width;
            if (ac.x > this.canvas.width) ac.x = 0;
            if (ac.y < 0) ac.y = this.canvas.height;
            if (ac.y > this.canvas.height) ac.y = 0;
        });

        // 3. STCA（衝突警告）の判定
        this.checkConflicts(timestamp);
    }

    // STCA衝突判定ロジック
    private checkConflicts(timestamp: number) {
        // 一旦すべての衝突フラグをリセット
        this.aircrafts.forEach(ac => ac.isConflict = false);

        // 総当たりで距離をチェック
        for (let i = 0; i < this.aircrafts.length; i++) {
            for (let j = i + 1; j < this.aircrafts.length; j++) {
                const ac1 = this.aircrafts[i];
                const ac2 = this.aircrafts[j];

                const dx = ac1.x - ac2.x;
                const dy = ac1.y - ac2.y;
                const horizontalDist = Math.hypot(dx, dy);
                const altitudeDiff = Math.abs(ac1.altitude - ac2.altitude);

                // 水平距離・垂直高度差ともにしきい値を下回った場合
                if (horizontalDist < this.CONFLICT_DISTANCE && altitudeDiff < this.CONFLICT_ALTITUDE) {
                    ac1.isConflict = true;
                    ac2.isConflict = true;
                    if (ac1.lastConflictTime === 0) ac1.lastConflictTime = timestamp;
                    if (ac2.lastConflictTime === 0) ac2.lastConflictTime = timestamp;
                } else {
                    // 解除されたらタイムスタンプをリセット
                    if (!ac1.isConflict) ac1.lastConflictTime = 0;
                    if (!ac2.isConflict) ac2.lastConflictTime = 0;
                }
            }
        }
    }

    // 描画メイン処理
    private draw(timestamp: number) {
        // 残像エフェクトのために、アルファ値を残して背景を塗りつぶす
        this.ctx.fillStyle = 'rgba(3, 18, 3, 0.2)';
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        this.drawRadarGrid();
        this.drawAircrafts(timestamp);
        this.drawSweepBeam();
    }

    // レーダーグリッド（同心円と十字線）の描画
    private drawRadarGrid() {
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;
        
        this.ctx.strokeStyle = 'rgba(0, 128, 0, 0.15)'; // スイープに馴染むよう薄めに設定
        this.ctx.lineWidth = 1;

        // 同心円の描画
        for (let r = 100; r <= 400; r += 100) {
            this.ctx.beginPath();
            this.ctx.arc(centerX, centerY, r, 0, Math.PI * 2);
            this.ctx.stroke();
        }

        // 十字線の描画
        this.ctx.beginPath();
        this.ctx.moveTo(centerX, 0); this.ctx.lineTo(centerX, this.canvas.height);
        this.ctx.moveTo(0, centerY); this.ctx.lineTo(this.canvas.width, centerY);
        this.ctx.stroke();
    }

    // 航空機とデータタグの描画
    private drawAircrafts(timestamp: number) {
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;

        this.aircrafts.forEach(ac => {
            // スイープビームとの位置関係から輝度（不透明度）を計算
            let acAngle = Math.atan2(ac.y - centerY, ac.x - centerX) * (180 / Math.PI);
            acAngle = (acAngle + 360 + 90) % 360; // 0度を真上に補正

            let angleDiff = this.sweepAngle - acAngle;
            while (angleDiff < 0) angleDiff += 360;

            let brightness = 0.08; // ビームが当たっていない時の基本輝度
            if (angleDiff < 120) { // ビーム通過後120度以内であれば徐々に減衰
                brightness = Math.max(brightness, 1.0 - (angleDiff * this.DECAY_RATE * 5));
            }

            // カラー設定の選定（STCA > 選択状態 > 通常トレイル）
            let color = `rgba(0, 255, 0, ${brightness})`;
            let isBlinkOn = true;

            if (ac.isConflict) {
                // STCA発生時は赤色で点滅
                isBlinkOn = (timestamp - ac.lastConflictTime) % (this.BLINK_INTERVAL * 2) < this.BLINK_INTERVAL;
                color = isBlinkOn ? 'rgba(255, 0, 0, 1.0)' : 'rgba(255, 0, 0, 0.1)';
            } else if (ac === this.selectedAircraft) {
                color = 'rgba(255, 255, 255, 1.0)'; // 選択中は常時最大の白色
            }

            this.ctx.fillStyle = color;
            this.ctx.strokeStyle = color;

            // 1. 航空機プロット（現在地）の描画
            this.ctx.beginPath();
            this.ctx.arc(ac.x, ac.y, 4, 0, Math.PI * 2);
            this.ctx.fill();

            // 2. STCA警告リング（危険時にプロットの周りを囲む点線円）
            if (ac.isConflict && isBlinkOn) {
                this.ctx.save();
                this.ctx.setLineDash([4, 4]);
                this.ctx.lineWidth = 1.5;
                this.ctx.beginPath();
                this.ctx.arc(ac.x, ac.y, 14, 0, Math.PI * 2);
                this.ctx.stroke();
                this.ctx.restore();
            }

            // 3. 選択状態のターゲットマーク
            if (ac === this.selectedAircraft && !ac.isConflict) {
                this.ctx.save();
                this.ctx.setLineDash([2, 2]);
                this.ctx.beginPath();
                this.ctx.arc(ac.x, ac.y, 12, 0, Math.PI * 2);
                this.ctx.stroke();
                this.ctx.restore();
            }

            // 4. 速度ベクトル（ベロシティ・ベクター）の描画
            const moveAngle = (ac.heading - 90) * (Math.PI / 180);
            const vectorLength = ac.speed * 0.08;
            this.ctx.beginPath();
            this.ctx.moveTo(ac.x, ac.y);
            this.ctx.lineTo(
                ac.x + Math.cos(moveAngle) * vectorLength,
                ac.y + Math.sin(moveAngle) * vectorLength
            );
            this.ctx.stroke();

            // 5. 管制データタグの描画
            this.ctx.font = '12px monospace';
            const tagX = ac.x + 15;
            const tagY = ac.y - 15;

            // 1行目: コールサイン
            this.ctx.fillText(ac.callsign, tagX, tagY);

            // 2行目: 高度情報 (指示変更中は ➔目標値 を表示)
            const curAlt = String(Math.round(ac.altitude)).padStart(3, '0');
            let altStr = `FL${curAlt}`;
            if (Math.round(ac.altitude) !== ac.targetAltitude) {
                altStr += `➔${String(ac.targetAltitude).padStart(3, '0')}`;
            }

            // 3行目: 速度と現在方位
            const curHdg = String(Math.round(ac.heading)).padStart(3, '0');
            let hdgStr = `HDG:${curHdg}`;
            if (Math.round(ac.heading) !== ac.targetHeading) {
                hdgStr += `➔${String(ac.targetHeading).padStart(3, '0')}`;
            }

            this.ctx.fillText(`${altStr}  ${ac.speed}KT`, tagX, tagY + 14);
            this.ctx.fillText(hdgStr, tagX, tagY + 28);

            // プロットとタグを繋ぐ引出線
            this.ctx.save();
            this.ctx.strokeStyle = ac.isConflict ? color : `rgba(0, 255, 0, ${Math.max(0.2, brightness * 0.5)})`;
            this.ctx.beginPath();
            this.ctx.moveTo(ac.x, ac.y);
            this.ctx.lineTo(tagX - 2, tagY + 5);
            this.ctx.stroke();
            this.ctx.restore();
        });
    }

    // 時計回りに回転するスイープビームの描画
    private drawSweepBeam() {
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;
        const radius = Math.min(centerX, centerY) * 0.95;

        this.ctx.save();
        this.ctx.translate(centerX, centerY);
        this.ctx.rotate((this.sweepAngle - 90) * (Math.PI / 180)); // 0度が真上を指すように回転

        // 扇形のグラデーションビーム
        const gradient = this.ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        gradient.addColorStop(0, 'rgba(0, 255, 0, 0)');
        gradient.addColorStop(0.8, 'rgba(0, 255, 0, 0.12)');
        gradient.addColorStop(1, 'rgba(0, 255, 0, 0.25)'); // 外枠が最も明るい

        this.ctx.fillStyle = gradient;
        this.ctx.beginPath();
        this.ctx.moveTo(0, 0);
        this.ctx.arc(0, 0, radius, 0, Math.PI * (25 / 180)); // 25度の扇形
        this.ctx.closePath();
        this.ctx.fill();

        // スイープビームの最前面（リーディングエッジ）の直線
        this.ctx.strokeStyle = 'rgba(0, 255, 0, 0.5)';
        this.ctx.lineWidth = 1.5;
        this.ctx.beginPath();
        this.ctx.moveTo(0, 0);
        this.ctx.lineTo(radius, 0);
        this.ctx.stroke();

        this.ctx.restore();
    }
}