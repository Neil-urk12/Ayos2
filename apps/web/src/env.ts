import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_API_URL: {
		public: true,
		static: true,
		schema: (value: string | undefined) => value?.trim().replace(/\/+$/, '') ?? '',
		description: 'Address of the API (apps/api); empty when it serves the dashboard itself'
	}
});
