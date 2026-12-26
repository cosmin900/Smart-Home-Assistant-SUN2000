/** What each connector type can be told to do; drives the WebUI controls and rule editor. */
export interface ConnectorOutput {
  id: string;
  label: string;
  kind: 'boolean' | 'number';
  /** Metric that reports the current value of this output. */
  stateMetric?: string;
  min?: number;
  max?: number;
  unit?: string;
}

export const CONNECTOR_OUTPUTS: Record<string, ConnectorOutput[]> = {
  shelly: [{ id: 'switch', label: 'Pornit / oprit', kind: 'boolean', stateMetric: 'relay_on' }],
  tuya: [{ id: 'switch', label: 'Pornit / oprit', kind: 'boolean', stateMetric: 'relay_on' }],
  'govee-cloud': [
    { id: 'power', label: 'Pornit / oprit', kind: 'boolean', stateMetric: 'heater_on' },
    {
      id: 'setTargetTemp',
      label: 'Temperatură țintă',
      kind: 'number',
      stateMetric: 'heater_target_temp_c',
      min: 5,
      max: 40,
      unit: '°C',
    },
  ],
  'lg-webos': [
    { id: 'power', label: 'Pornit / oprit', kind: 'boolean', stateMetric: 'tv_power_on' },
    { id: 'mute', label: 'Fără sunet', kind: 'boolean', stateMetric: 'tv_muted' },
    { id: 'volume', label: 'Volum', kind: 'number', stateMetric: 'tv_volume', min: 0, max: 100 },
  ],
};
