export const GRADING_CONFIG = {
    hardGates: {
        requireBuild: true,
        requireDepInstall: true,
        requireAppStart: true,
        maxEslintFatal: 0,
        requireValidSubmission: true
    },

    universal: {
        weights: {
            duplication: 20,
            complexity: 15,
            functionSize: 10,
            nestingDepth: 10,
            architecture: 15,
            webQuality: 10,
            deadCode: 5
        },
        rules: {
            duplication: {
                maxTolerance: 3,         // Toleransi duplikasi 3%
                severeThreshold: 35,     // Di atas 35% masuk indikasi plagiarisme/flagging
                penaltyPerPercent: 3     // -3 Poin per 1% kelebihan
            },
            complexity: {
                safeMax: 5,              // Cyclomatic max 5 per fungsi
                penaltyPerPoint: 3,      // -2 Poin per kelebihan poin kompleksitas
                ratioPenaltyMax: 35,     // Maksimal 35% denda dari rasio fungsi
            },
            functionSize: {
                idealMaxLoc: 40,         // Maksimal 40 baris per fungsi wajar
                penaltyPer10Lines: 2,    // -2 Poin setiap kelebihan 10 baris
                ratioPenaltyMax: 35,     // Maksimal 35% denda dari rasio fungsi
                excessBlockSize: 10
            },
            nestingDepth: {
                maxDepth: 3,             // Maksimal nesting 3 level (if dalam if dalam if)
                penaltyPerDepth: 8       // -8 Poin per kelebihan level
            },
            architecture: {
                circularDepPenalty: 20,  // -10 Poin langsung jika ada circular
                highCouplingPenalty: 10,
                maxCoupling: 12          // Maksimal import dependencies per file
            },
            webQuality: {
                penaltyPerIssue: 5       // Placeholder V3
            },
            deadCode: {
                penaltyPerItem: 4        // Placeholder V3
            }
        }
    },

    technologies: {
        technologySpecificWeight: 15,
        react: {
            rules: {
                godComponentThresholds: {
                    minLoc: 250,         
                    minHooks: 5,         
                    minImports: 10  
                },
                riskPenalty: 25
            }
        },
        vue: {
            rules: {
                godComponentThresholds: {
                    minLoc: 250,          
                    minReactivityCalls: 5, // ref, reactive, computed, watch, onMounted, dll.
                    minImports: 10,
                },
                godComponentPenalty: 25,
                vForMissingKeyPenalty: 15,
                directDomPenalty: 20,
            },
        },
        vanilla: {
            rules: {
                inlineEventPenalty: 10,
                inlineStylePenalty: 8,
                globalPollutionPenalty: 15,// -15 Poin per variabel/fungsi tanpa scope module
                domQueryInLoopPenalty: 25  // -25 Poin fatal jika querySelector ada di dalam for/while
            }
        },
        laravel: {
            rules: {
                fatControllerMaxLoc: 50, // Batas wajar baris kode di dalam satu method Controller
                fatControllerPenalty: 25, // -25 Poin tiap pelanggaran Fat Controller
                bladeLogicPenalty: 35     // -35 Poin jika pakai @php mentahan (logic berat) di dalam View
            }
        }
    },
};