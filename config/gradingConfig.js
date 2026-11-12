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
                penaltyPerPercent: 2     // -2 Poin per 1% kelebihan
            },
            complexity: {
                safeMax: 5,              // Cyclomatic max 5 per fungsi
                penaltyPerPoint: 2,      // -2 Poin per kelebihan poin kompleksitas
                ratioPenaltyMax: 30,     // Maksimal 30% denda dari rasio fungsi
            },
            functionSize: {
                idealMaxLoc: 40,         // Maksimal 40 baris per fungsi wajar
                penaltyPer10Lines: 1,    // -1 Poin setiap kelebihan 10 baris
                ratioPenaltyMax: 30,     // Maksimal 30% denda dari rasio fungsi
                excessBlockSize: 10
            },
            nestingDepth: {
                maxDepth: 3,             // Maksimal nesting 3 level (if dalam if dalam if)
                penaltyPerDepth: 3       // -3 Poin per kelebihan level
            },
            architecture: {
                circularDepPenalty: 10,  // -10 Poin langsung jika ada circular
                maxCoupling: 15          // Maksimal import dependencies per file
            },
            webQuality: {
                penaltyPerIssue: 2       // Placeholder V2
            },
            deadCode: {
                penaltyPerItem: 1        // Placeholder V2
            }
        }
    },

    technologies: {
        technologySpecificWeight: 15,
        react: {
            rules: {
                godComponentThresholds: {
                    minLoc: 300,         
                    minHooks: 5,         
                    minImports: 10  
                },
                riskPenalty: 5
            }
        },
        vanilla: {
            rules: {
                inlineEventPenalty: 2,
                inlineStylePenalty: 2,
                globalPollutionPenalty: 3,// -3 Poin per variabel/fungsi tanpa scope module
                domQueryInLoopPenalty: 5  // -5 Poin fatal jika querySelector ada di dalam for/while
            }
        },
        laravel: {
            rules: {
                fatControllerMaxLoc: 50, // Batas wajar baris kode di dalam satu method Controller
                fatControllerPenalty: 30, // -20 Poin tiap pelanggaran Fat Controller
                bladeLogicPenalty: 50     // -15 Poin jika pakai @php mentahan (logic berat) di dalam View
            }
        }
    },
};