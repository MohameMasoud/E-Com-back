UPDATE "countries"
SET "enabled_shipping_providers" = '["manual","aramex"]'::jsonb,
    "updated_at" = CURRENT_TIMESTAMP
WHERE "code" IN ('SA', 'EG');

UPDATE "store_settings"
SET "value" = jsonb_set(
      COALESCE("value", '{}'::jsonb),
      '{carriers}',
      jsonb_build_array(
        COALESCE(
          (
            SELECT carrier
            FROM jsonb_array_elements(COALESCE("value"->'carriers', '[]'::jsonb)) AS carrier
            WHERE carrier->>'key' = 'aramex'
            LIMIT 1
          ),
          '{"key":"aramex","nameAr":"أرامكس (Aramex)","nameEn":"Aramex","enabled":false,"isDefault":false,"mode":"test","flatRate":28,"freeShippingThreshold":350,"estimatedDaysMin":2,"estimatedDaysMax":4}'::jsonb
        )
      )
    ),
    "updated_at" = CURRENT_TIMESTAMP
WHERE "key" IN ('shipping_config', 'shipping_config_EG');
