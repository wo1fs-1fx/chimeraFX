/* ChimeraFX for After Effects — the plug-in property list, compiled with Rez. */
#include "AEConfig.h"
#include "AE_EffectVers.h"

#ifndef AE_OS_WIN
	#include <AE_General.r>
#endif

#include "ChimeraFX_PiPLFlags.h"

resource 'PiPL' (16000) {
	{
		Kind {
			AEEffect
		},
		Name {
			"ChimeraFX"
		},
		Category {
			"ChimeraFX"
		},
#ifdef AE_OS_WIN
	#if defined(AE_PROC_INTELx64)
		CodeWin64X86 {"EffectMain"},
	#elif defined(AE_PROC_ARM64)
		CodeWinARM64 {"EffectMain"},
	#endif
#elif defined(AE_OS_MAC)
		CodeMacIntel64 {"EffectMain"},
		CodeMacARM64 {"EffectMain"},
#endif
		AE_PiPL_Version {
			2,
			0
		},
		AE_Effect_Spec_Version {
			PF_PLUG_IN_VERSION,
			PF_PLUG_IN_SUBVERS
		},
		AE_Effect_Version {
			CFX_PIPL_VERSION
		},
		AE_Effect_Info_Flags {
			0
		},
		AE_Effect_Global_OutFlags {
			CFX_PIPL_OUT_FLAGS
		},
		AE_Effect_Global_OutFlags_2 {
			CFX_PIPL_OUT_FLAGS2
		},
		AE_Effect_Match_Name {
			"ChimeraFX Look"
		},
		AE_Reserved_Info {
			0
		},
		AE_Effect_Support_URL {
			"https://github.com/wo1fs-1fx/chimeraFX"
		}
	}
};
