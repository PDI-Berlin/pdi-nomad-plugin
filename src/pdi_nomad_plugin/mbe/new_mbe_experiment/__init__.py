from nomad.config.models.plugins import DashboardEntryPoint


class NewMbeExperimentDashboardEntryPoint(DashboardEntryPoint):
    def load(self):
        from pdi_nomad_plugin.mbe.new_mbe_experiment.app import app

        return app


new_mbe_experiment = NewMbeExperimentDashboardEntryPoint(
    name='Holder Loading',
    description=(
        'Assign substrates and inserts to a physical holder and save its loadout.'
    ),
    id_url_safe='new-mbe-experiment',
    launch_modes=['embedded', 'tab'],
)
