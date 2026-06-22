export interface AircraftState {
    callsign: string;
    x: number;             // Canvas上のX座標
    y: number;              // Canvas上のY座標
    speed: number;          // 速度 (ノット)
    
    // 現在の値
    heading: number;        // 現在の機首方位 (0〜359度)
    altitude: number;       // 現在の高度 (フライトレベル: FL)

    // 管制コマンドによる目標値
    targetHeading: number;  
    targetAltitude: number; 

    // STCA（衝突警告）用の状態管理
    isConflict: boolean;    // 現在衝突リスクがあるか
    lastConflictTime: number; // 最後に衝突を検知した時間（ミリ秒）
}