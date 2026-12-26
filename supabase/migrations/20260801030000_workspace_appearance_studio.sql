-- Extend the appearance envelope for the expanded appearance editor.
update public.user_workspace_preferences
set
  global_config = coalesce(global_config, '{}'::jsonb)
    || jsonb_build_object(
      'appearanceHistory', coalesce(global_config->'appearanceHistory', '[]'::jsonb),
      'appearance', coalesce(global_config->'appearance', '{}'::jsonb) || jsonb_build_object(
        'headingFont', coalesce(global_config->'appearance'->>'headingFont', 'modern'),
        'titleScale', coalesce(global_config->'appearance'->>'titleScale', 'normal'),
        'helperTextScale', coalesce(global_config->'appearance'->>'helperTextScale', 'normal'),
        'interactionSpacing', coalesce(global_config->'appearance'->>'interactionSpacing', 'balanced'),
        'glow', coalesce(global_config->'appearance'->>'glow', 'medium'),
        'glass', coalesce(global_config->'appearance'->>'glass', 'subtle'),
        'shadows', coalesce(global_config->'appearance'->>'shadows', 'soft'),
        'borders', coalesce(global_config->'appearance'->>'borders', 'subtle'),
        'gradients', coalesce(global_config->'appearance'->>'gradients', 'subtle'),
        'backgroundStyle', coalesce(global_config->'appearance'->>'backgroundStyle', 'radial'),
        'transparency', coalesce(global_config->'appearance'->>'transparency', 'balanced'),
        'focusStyle', coalesce(global_config->'appearance'->>'focusStyle', 'standard'),
        'colorVision', coalesce(global_config->'appearance'->>'colorVision', 'normal'),
        'pageEnterMotion', coalesce(global_config->'appearance'->>'pageEnterMotion', 'cinematic'),
        'hoverMotion', coalesce(global_config->'appearance'->>'hoverMotion', 'soft'),
        'pressMotion', coalesce(global_config->'appearance'->>'pressMotion', 'spring'),
        'pageTransitionMotion', coalesce(global_config->'appearance'->>'pageTransitionMotion', 'cinematic'),
        'feedbackMotion', coalesce(global_config->'appearance'->>'feedbackMotion', 'soft'),
        'loadingMotion', coalesce(global_config->'appearance'->>'loadingMotion', 'soft'),
        'motionSpeed', coalesce(global_config->'appearance'->>'motionSpeed', 'normal'),
        'motionBounce', coalesce(global_config->'appearance'->>'motionBounce', 'spring'),
        'motionGlow', coalesce(global_config->'appearance'->>'motionGlow', 'medium'),
        'contextPreset', coalesce(global_config->'appearance'->>'contextPreset', 'standard'),
        'autoContext', case
          when global_config->'appearance'->>'autoContext' in ('true', 'false')
            then (global_config->'appearance'->>'autoContext')::boolean
          else false
        end
      )
    ),
  schema_version = greatest(coalesce(schema_version, 1), 6),
  updated_at = now()
