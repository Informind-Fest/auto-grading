export const GRADING_CONFIG = {
    execution: {
        buildRunner: "docker",             // "docker" (multi-Node terisolasi) | "local" (host langsung)
        fallbackToLocalIfNoDocker: false,  // Jika false, gagal jelas saat Docker tidak berjalan
        defaultNodeMajor: 22,              // Versi Node default jika repo tidak menentukan versi
        supportedNodeMajors: [14, 16, 18, 20, 22, 24],
        fallbackNodeMajors: [22, 20, 18, 16],
        minNodeMajor: 14,
        maxNodeMajor: 24,
        docker: {
            imageVariant: "slim",          // node:<major>-slim (Debian/glibc, stabil untuk Vite/Next/SWC)
            cpus: "2",
            memory: "2g",
            pidsLimit: 256,
            useCacheVolume: true,
            cacheVolumeName: "informind-grader-pkg-cache",
            timeoutMs: 240000,             // 4 menit untuk install + build di container
            pullTimeoutMs: 180000          // 3 menit untuk pull image baru
        }
    },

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
                maxTolerance: 3,           // Toleransi duplikasi 3%
                severeThreshold: 35,       // Di atas 35% diberi flag HIGH_DUP
                penaltyPerPercent: 3       // -3 Quality Score per 1% kelebihan
            },
            complexity: {
                safeMax: 5,                // Cyclomatic max 5 per fungsi
                minBaselineFuncs: 10,      // Baseline minimal jumlah fungsi (proyek kecil tetap stabil)
                ratioPenaltyScale: 60,     // Skala penalti rasio fungsi di atas safeMax
                avgExcessScale: 15         // Skala penalti rata-rata kelebihan complexity per fungsi
            },
            functionSize: {
                idealMaxLoc: 40,           // Maksimal 40 baris per fungsi wajar
                excessBlockSize: 10,       // Setiap kelebihan 10 baris dihitung 1 blok
                minBaselineFuncs: 10,      // Baseline minimal jumlah fungsi
                ratioPenaltyScale: 60,     // Skala penalti rasio fungsi di atas idealMaxLoc
                avgExcessScale: 15         // Skala penalti rata-rata blok kelebihan per fungsi
            },
            nestingDepth: {
                maxDepth: 3,               // Maksimal nesting 3 level (if dalam if dalam if)
                minBaselineFuncs: 10,      // Baseline minimal jumlah fungsi
                penaltyPerUnit: 8          // Pada baseline 10 fungsi: -8 per pelanggaran
            },
            architecture: {
                circularDepPenalty: 20,    // -20 Quality Score per circular dependency (selalu tegas)
                maxCoupling: 12,           // Maksimal import dependencies per file
                minBaselineFiles: 10,      // Baseline minimal jumlah file kode
                highCouplingPenaltyPerUnit: 10 // Pada baseline 10 file: -10 per file high coupling
            },
            webQuality: {
                minBaselineUiFiles: 5,     // Baseline minimal jumlah file UI/CSS
                penaltyPerUnit: 5          // Pada baseline 5 file UI: -5 per isu
            },
            deadCode: {
                minBaselineFiles: 10,      // Baseline minimal jumlah file kode
                penaltyPerUnit: 4          // Pada baseline 10 file: -4 per item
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
                minBaselineComponents: 4,
                riskPenalty: 25            // Pada baseline 4 komponen: -25 per God Component
            }
        },
        vue: {
            rules: {
                godComponentThresholds: {
                    minLoc: 250,
                    minReactivityCalls: 5, // ref, reactive, computed, watch, onMounted, dll.
                    minImports: 10,
                },
                minBaselineComponents: 4,
                godComponentPenalty: 25,   // Pada baseline 4 komponen .vue: -25 per God Component
                vForMissingKeyPenalty: 15, // Pada baseline 4 komponen .vue: -15 per v-for tanpa :key
                directDomPenalty: 20,      // Pada baseline 4 komponen .vue: -20 per akses DOM langsung
            },
        },
        vanilla: {
            rules: {
                minBaselineHtmlFiles: 2,
                minBaselineJsFiles: 2,
                inlineEventPenalty: 10,    // Pada baseline 2 file HTML: -10 per inline event
                inlineStylePenalty: 8,     // Pada baseline 2 file HTML: -8 per inline style
                globalPollutionPenalty: 15,// Pada baseline 2 file JS: -15 per file tanpa scope module
                domQueryInLoopPenalty: 25  // Pada baseline 2 file JS: -25 per DOM query dalam loop
            }
        },
        laravel: {
            rules: {
                fatControllerMaxLoc: 50,   // Batas wajar baris kode di dalam satu method Controller
                minBaselineControllers: 4,
                fatControllerPenalty: 25,  // Pada baseline 4 controller: -25 per Fat Controller
                minBaselineViews: 3,
                bladeLogicPenalty: 35      // Pada baseline 3 view: -35 per pelanggaran @php/<?php di Blade
            }
        },
        ci: {
            rules: {
                fatControllerMaxLoc: 50,   // Batas wajar baris kode di dalam satu method Controller
                minBaselineControllers: 4,
                fatControllerPenalty: 25,  // Pada baseline 4 controller: -25 per Fat Controller
                minBaselineViews: 3,
                viewLogicPenalty: 35,      // Pada baseline 3 view: -35 per pelanggaran logika PHP/MVC di View
                maxViewPhpStatements: 6    // Batas statement prosedural non-rendering dalam 1 blok <?php di View
            }
        }
    },
};
