"""Run in Blender on the TILTO Intro rig before exporting the website model or rendering stills."""

from math import pi, cos, sin
from statistics import median

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def seat_fasteners(scene):
    # Work in each link's rest frame so the heads stay attached in every pose.
    shells = {2: 'E 002', 3: 'E 003', 4: 'E 007'}
    count = 0

    for joint, prefix in shells.items():
        shell = next(obj for obj in scene.objects if obj.name.startswith(prefix))
        surface = BVHTree.FromPolygons(
            [shell.matrix_local @ vertex.co * 1000 for vertex in shell.data.vertices],
            [face.vertices[:] for face in shell.data.polygons],
        )

        for cap in shell.parent.children:
            if cap.type != 'EMPTY':
                continue

            if cap.name.split('.')[0] == 'Centre':
                # The centre is the axle, not a fifth mounting screw.
                for part in cap.children:
                    part.hide_render = True

                continue

            if cap.name.split('.')[0] != 'Mount':
                continue

            # A ray down the centre goes through the hole. Sample the flat seat
            # around it, below the outside of the moulded cheek.
            origin = cap.location * 1000
            axis = cap.rotation_quaternion @ Vector((0, 0, 1))
            offsets = []

            for sample in range(16):
                angle = 2 * pi * sample / 16
                radial = cap.rotation_quaternion @ Vector((cos(angle), sin(angle), 0))
                hit = surface.ray_cast(origin + radial * 2.1 + axis * 2, -axis, 15)[0]

                if hit is not None:
                    offsets.append((hit - origin).dot(axis))

            # A narrow cutout crosses some of the seats on the upper arm.
            if len(offsets) < 14:
                raise ValueError(f'Missing J{joint} seat for {cap.name}')

            if max(offsets) - min(offsets) > 0.1:
                raise ValueError(f'Uneven J{joint} seat for {cap.name}')

            # Seat the 1.335 mm rim with 0.055 mm overlap for the simplified mesh.
            cap.location = (origin + (median(offsets) + 1.28) * axis) / 1000
            count += 1

    if count != 24:
        raise ValueError(f'Expected 24 joint screws, found {count}')

    bpy.context.view_layer.update()


if __name__ == '__main__':
    seat_fasteners(bpy.context.scene)
