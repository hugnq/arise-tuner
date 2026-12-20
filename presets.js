// ============================================================================
// CONSTANTS & BUILT-IN PEDRO STRATEGY PRESETS
// ============================================================================
const FIELD_IN = 144;
const COLORS = ['#4e79a7', '#f28e2b', '#edc948', '#b07aa1', '#e15759', '#76b7b2', '#59a14f'];

const STRATEGY_PRESETS = {
  "red_v6": {
    "label": "Red Solo v6 (Shoot 2 & 3 quay Hive • 7 chặng)",
    "filename": "RedSoloAuto_ReturnShoot4-v6.pp.json",
    "data": {
      "version": "2.0.0",
      "timestamp": "2026-11-27T08:06:42.182Z",
      "startPoint": {
        "x": 56,
        "y": 8,
        "headingDeg": 180
      },
      "lines": [
        {
          "id": "line-v3-01-garden1",
          "color": "#4e79a7",
          "name": "1. pickPollenGarden1Path (SHOOT_1 -> Garden 1)",
          "locked": false,
          "waitBeforeMs": 2300,
          "waitAfterMs": 500,
          "waitBeforeName": "SHOOT_1 (4 Preload -> Tip #1)",
          "waitAfterName": "GARDEN1_INTAKE_TAIL (0.2s)",
          "kind": "atomic",
          "endPoint": {
            "x": 11.0401,
            "y": 7.7105
          },
          "controlPoints": [],
          "heading": {
            "type": "constant",
            "reverse": false,
            "degrees": 180,
            "startDeg": 180,
            "endDeg": 180,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v6-02-shoot2",
          "color": "#f28e2b",
          "name": "2. gardenToShoot2Path (Garden 1 -> Điểm bắn SHOOT_2, quay về Hive)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 1950,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_2 (góc 268° hướng về Hive)",
          "kind": "atomic",
          "endPoint": {
            "x": 57,
            "y": 129.5
          },
          "controlPoints": [
            { "x": 15.9187, "y": 18.1163 },
            { "x": 24, "y": 120 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 268,
            "startDeg": 180,
            "endDeg": 268,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v6-03-flower1",
          "color": "#edc948",
          "name": "3. shoot2ToFlower1Path (SHOOT_2 -> Flower 1 lấy bóng)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 1200,
          "waitBeforeName": "",
          "waitAfterName": "INTAKE_FLOWER_1",
          "kind": "atomic",
          "endPoint": {
            "x": 43.5756,
            "y": 130.8875
          },
          "controlPoints": [
            { "x": 51, "y": 120.5 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 75.9898,
            "startDeg": 268,
            "endDeg": 75.9898,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v6-04-shoot3",
          "color": "#b07aa1",
          "name": "4. flower1ToShoot3Path (Flower 1 -> Quay về chỗ cũ bắn SHOOT_3)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 1950,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_3 (Tip #2, góc 268°)",
          "kind": "atomic",
          "endPoint": {
            "x": 57,
            "y": 129.5
          },
          "controlPoints": [
            { "x": 51, "y": 120.5 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 268,
            "startDeg": 75.9898,
            "endDeg": 268,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v6-05-flower2",
          "color": "#e15759",
          "name": "5. shoot3ToFlower2Path (SHOOT_3 -> Flower 2)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 500,
          "waitBeforeName": "",
          "waitAfterName": "INTAKE_FLOWER_2 (0.3s)",
          "kind": "atomic",
          "endPoint": {
            "x": 9.7013,
            "y": 44.7011
          },
          "controlPoints": [
            { "x": 26, "y": 118 },
            { "x": 22, "y": 46 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 172.305,
            "startDeg": 268,
            "endDeg": 172.305,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v5-06-shoot4",
          "color": "#76b7b2",
          "name": "6. shoot4Path (Flower 2 -> SHOOT_4 chỗ cũ, spinup sẵn trên đường chạy)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 1950,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_4 (0.15s settle + 4 viên)",
          "kind": "atomic",
          "endPoint": {
            "x": 56.1176,
            "y": 13.1852
          },
          "controlPoints": [],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 90,
            "startDeg": 172.305,
            "endDeg": 90,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v5-07-park",
          "color": "#59a14f",
          "name": "7. autoParkPath (SHOOT_4 -> AUTO_PARK qua CP 20,40)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 0,
          "waitBeforeName": "",
          "waitAfterName": "AUTO_PARK",
          "kind": "atomic",
          "endPoint": {
            "x": 6.3553,
            "y": 107.5712
          },
          "controlPoints": [
            { "x": 20, "y": 40 }
          ],
          "heading": {
            "type": "constant",
            "reverse": false,
            "degrees": 90,
            "startDeg": 90,
            "endDeg": 90,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        }
      ],
      "shapes": [],
      "sequence": [
        { "kind": "path", "lineId": "line-v3-01-garden1" },
        { "kind": "path", "lineId": "line-v6-02-shoot2" },
        { "kind": "path", "lineId": "line-v6-03-flower1" },
        { "kind": "path", "lineId": "line-v6-04-shoot3" },
        { "kind": "path", "lineId": "line-v6-05-flower2" },
        { "kind": "path", "lineId": "line-v5-06-shoot4" },
        { "kind": "path", "lineId": "line-v5-07-park" }
      ],
      "fieldPoints": [],
      "robot": {
        "forwardVelocity": 75,
        "strafeVelocity": 65,
        "aVelocity": 3.141592653589793,
        "kFriction": 0.1,
        "rLength": 16,
        "rWidth": 16,
        "safetyMargin": 1,
        "maxAcceleration": 50,
        "maxDeceleration": 50
      },
      "activePaths": []
    }
  },
  "red_v3": {
    "label": "Red Solo v3 (Return Shoot 4 • 5 chặng)",
    "filename": "RedSoloAuto_ReturnShoot4-v3.json.pp.json",
    "data": {
      "version": "2.0.0",
      "timestamp": "2026-11-27T08:07:00.811Z",
      "startPoint": {
        "x": 56,
        "y": 8,
        "headingDeg": 180
      },
      "lines": [
        {
          "id": "line-v3-01-garden1",
          "color": "#4e79a7",
          "name": "1. pickPollenGarden1Path (SHOOT_1 -> Garden 1)",
          "locked": false,
          "waitBeforeMs": 2300,
          "waitAfterMs": 500,
          "waitBeforeName": "SHOOT_1 (4 Preload -> Tip #1)",
          "waitAfterName": "GARDEN1_INTAKE_TAIL (0.2s)",
          "kind": "atomic",
          "endPoint": { "x": 11.0401, "y": 7.7105 },
          "controlPoints": [],
          "heading": {
            "type": "constant",
            "reverse": false,
            "degrees": 180,
            "startDeg": 180,
            "endDeg": 180,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v3-02-flower1",
          "color": "#f28e2b",
          "name": "2. gardenToFlower1Path (Garden 1 -> Flower 1)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 5100,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_2 + INTAKE_FLOWER_1 + SHOOT_3 (Tip #2)",
          "kind": "atomic",
          "endPoint": { "x": 43.5756, "y": 130.8875 },
          "controlPoints": [
            { "x": 15.9187, "y": 18.1163 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 75.9898,
            "startDeg": 180,
            "endDeg": 75.9898,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v3-03-flower2",
          "color": "#e15759",
          "name": "3. flower1ToFlower2Path (Flower 1 -> Flower 2)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 500,
          "waitBeforeName": "",
          "waitAfterName": "INTAKE_FLOWER_2 (0.3s)",
          "kind": "atomic",
          "endPoint": { "x": 9.7013, "y": 44.7011 },
          "controlPoints": [
            { "x": 19.3829, "y": 45.2298 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 172.305,
            "startDeg": 75.9898,
            "endDeg": 172.305,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v3-04-shoot4",
          "color": "#76b7b2",
          "name": "4. shoot4Path (Flower 2 -> SHOOT_4 chỗ cũ, spinup sẵn trên đường chạy)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 1950,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_4 (0.15s settle + 4 viên)",
          "kind": "atomic",
          "endPoint": { "x": 56.1176, "y": 13.1852 },
          "controlPoints": [],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 90,
            "startDeg": 172.305,
            "endDeg": 90,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-v3-05-park",
          "color": "#59a14f",
          "name": "5. autoParkPath (SHOOT_4 -> AUTO_PARK qua CP 20,40)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 0,
          "waitBeforeName": "",
          "waitAfterName": "AUTO_PARK",
          "kind": "atomic",
          "endPoint": { "x": 6.3553, "y": 107.5712 },
          "controlPoints": [
            { "x": 20, "y": 40 }
          ],
          "heading": {
            "type": "constant",
            "reverse": false,
            "degrees": 90,
            "startDeg": 90,
            "endDeg": 90,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        }
      ],
      "shapes": [],
      "sequence": [
        { "kind": "path", "lineId": "line-v3-01-garden1" },
        { "kind": "path", "lineId": "line-v3-02-flower1" },
        { "kind": "path", "lineId": "line-v3-03-flower2" },
        { "kind": "path", "lineId": "line-v3-04-shoot4" },
        { "kind": "path", "lineId": "line-v3-05-park" }
      ],
      "fieldPoints": [],
      "robot": {
        "forwardVelocity": 75,
        "strafeVelocity": 65,
        "aVelocity": 3.141592653589793,
        "kFriction": 0.1,
        "rLength": 16,
        "rWidth": 16,
        "safetyMargin": 1,
        "maxAcceleration": 50,
        "maxDeceleration": 50
      },
      "activePaths": []
    }
  },
  "blue_v1": {
    "label": "Blue Solo (Return Shoot 4 • 5 chặng)",
    "filename": "BlueSoloAuto_ReturnShoot4.json.pp.json",
    "data": {
      "version": "2.0.0",
      "timestamp": "2026-11-27T08:07:14.126Z",
      "startPoint": {
        "x": 88,
        "y": 136,
        "headingDeg": 0
      },
      "lines": [
        {
          "id": "line-blue-01-garden1",
          "color": "#4e79a7",
          "name": "1. pickPollenGarden1Path (SHOOT_1 -> Blue Garden 1)",
          "locked": false,
          "waitBeforeMs": 2300,
          "waitAfterMs": 200,
          "waitBeforeName": "SHOOT_1 (4 Preload -> Tip #1)",
          "waitAfterName": "GARDEN1_INTAKE_TAIL (0.2s)",
          "kind": "atomic",
          "endPoint": { "x": 132.9599, "y": 136.2895 },
          "controlPoints": [],
          "heading": {
            "type": "constant",
            "reverse": false,
            "degrees": 0,
            "startDeg": 0,
            "endDeg": 0,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-blue-02-flower1",
          "color": "#f28e2b",
          "name": "2. gardenToFlower1Path (Blue Garden 1 -> Blue Flower 1)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 5100,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_2 + INTAKE_FLOWER_1 + SHOOT_3 (Tip #2)",
          "kind": "atomic",
          "endPoint": { "x": 100.4244, "y": 13.1125 },
          "controlPoints": [
            { "x": 128.0813, "y": 125.8837 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 255.9898,
            "startDeg": 0,
            "endDeg": 255.9898,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-blue-03-flower2",
          "color": "#e15759",
          "name": "3. flower1ToFlower2Path (Blue Flower 1 -> Blue Flower 2)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 300,
          "waitBeforeName": "",
          "waitAfterName": "INTAKE_FLOWER_2 (0.3s)",
          "kind": "atomic",
          "endPoint": { "x": 134.2987, "y": 99.2989 },
          "controlPoints": [
            { "x": 124.6171, "y": 98.7702 }
          ],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 352.305,
            "startDeg": 255.9898,
            "endDeg": 352.305,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-blue-04-shoot4",
          "color": "#76b7b2",
          "name": "4. shoot4Path (Blue Flower 2 -> SHOOT_4, spinup sẵn trên đường chạy)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 1950,
          "waitBeforeName": "",
          "waitAfterName": "SHOOT_4 (0.15s settle + 4 viên)",
          "kind": "atomic",
          "endPoint": { "x": 87.8824, "y": 130.8148 },
          "controlPoints": [],
          "heading": {
            "type": "linear",
            "reverse": false,
            "degrees": 270,
            "startDeg": 352.305,
            "endDeg": 270,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        },
        {
          "id": "line-blue-05-park",
          "color": "#59a14f",
          "name": "5. autoParkPath (SHOOT_4 -> Blue AUTO_PARK qua CP 124,104)",
          "locked": false,
          "waitBeforeMs": 0,
          "waitAfterMs": 0,
          "waitBeforeName": "",
          "waitAfterName": "AUTO_PARK",
          "kind": "atomic",
          "endPoint": { "x": 137.6447, "y": 36.4288 },
          "controlPoints": [
            { "x": 124, "y": 104 }
          ],
          "heading": {
            "type": "constant",
            "reverse": false,
            "degrees": 270,
            "startDeg": 270,
            "endDeg": 270,
            "piecewiseHeading": {
              "segments": [
                {
                  "startProgress": 0,
                  "endProgress": 1,
                  "interpolationType": "linear",
                  "reversed": false,
                  "parameters": { "startDeg": 0, "endDeg": 0 }
                }
              ]
            }
          }
        }
      ],
      "shapes": [],
      "sequence": [
        { "kind": "path", "lineId": "line-blue-01-garden1" },
        { "kind": "path", "lineId": "line-blue-02-flower1" },
        { "kind": "path", "lineId": "line-blue-03-flower2" },
        { "kind": "path", "lineId": "line-blue-04-shoot4" },
        { "kind": "path", "lineId": "line-blue-05-park" }
      ],
      "fieldPoints": [],
      "robot": {
        "forwardVelocity": 75,
        "strafeVelocity": 65,
        "aVelocity": 3.141592653589793,
        "kFriction": 0.1,
        "rLength": 16,
        "rWidth": 16,
        "safetyMargin": 1,
        "maxAcceleration": 50,
        "maxDeceleration": 50
      },
      "activePaths": []
    }
  }
};