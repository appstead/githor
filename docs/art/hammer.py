# githor's hammer: a Norse war hammer whose head carries a glowing git branch graph. Rendered with a transparent
# background; the lightning is drawn over it in SVG.
import math
import sys

import bpy
from mathutils import Vector

OUT = sys.argv[sys.argv.index('--') + 1]
SIZE = int(sys.argv[sys.argv.index('--') + 2])

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def material(name, color, metallic=0.0, roughness=0.5, emission=None, strength=0.0, noise=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Metallic'].default_value = metallic
    p.inputs['Roughness'].default_value = roughness
    if emission:
        p.inputs['Emission Color'].default_value = (*emission, 1)
        p.inputs['Emission Strength'].default_value = strength
    if noise:
        # Hammered iron: the roughness and the colour wander a little.
        tex = nt.nodes.new('ShaderNodeTexNoise')
        tex.inputs['Scale'].default_value = 14.0
        tex.inputs['Detail'].default_value = 8.0
        ramp = nt.nodes.new('ShaderNodeMapRange')
        ramp.inputs['To Min'].default_value = roughness - noise
        ramp.inputs['To Max'].default_value = roughness + noise
        nt.links.new(tex.outputs['Fac'], ramp.inputs['Value'])
        nt.links.new(ramp.outputs['Result'], p.inputs['Roughness'])
        bump = nt.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = 0.25
        bump.inputs['Distance'].default_value = 0.02
        nt.links.new(tex.outputs['Fac'], bump.inputs['Height'])
        nt.links.new(bump.outputs['Normal'], p.inputs['Normal'])
    return m


IRON = material('iron', (0.11, 0.12, 0.135), metallic=1.0, roughness=0.34, noise=0.12)
STEEL = material('steel', (0.55, 0.57, 0.6), metallic=1.0, roughness=0.22, noise=0.06)
LEATHER = material('leather', (0.085, 0.05, 0.03), roughness=0.7, noise=0.12)
RUNE = material('rune', (0.0, 0.0, 0.0), roughness=0.4, emission=(0.2, 0.55, 1.0), strength=2.2)
NODE = material('node', (0.0, 0.0, 0.0), roughness=0.4, emission=(1.0, 0.42, 0.1), strength=2.6)

parts = []


def keep(obj, mat):
    obj.data.materials.append(mat)
    parts.append(obj)
    return obj


def box(name, size, loc, mat, bevel=0.05):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    mod = o.modifiers.new('bevel', 'BEVEL')
    mod.width = bevel
    mod.segments = 4
    bpy.ops.object.shade_smooth()
    return keep(o, mat)


# The head: a block with flared faces at both ends, and a steel band round the middle.
box('head', (2.3, 0.95, 0.95), (0, 0, 0), IRON, bevel=0.07)
for x in (-1.2, 1.2):
    box('face', (0.22, 1.12, 1.12), (x, 0, 0), STEEL, bevel=0.06)
box('band', (0.34, 1.02, 1.02), (0, 0, 0), STEEL, bevel=0.04)


def curve(name, points, depth, mat):
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    data.bevel_depth = depth
    data.bevel_resolution = 4
    spline = data.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for p, co in zip(spline.points, points):
        p.co = (*co, 1)
    o = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(o)
    return keep(o, mat)


def sphere(loc, r, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=32, ring_count=16)
    bpy.ops.object.shade_smooth()
    return keep(bpy.context.object, mat)


# The rune on the front face (it faces the camera, -Y): a trunk, a branch that leaves and comes back, commits.
y = -0.49
trunk_z = -0.16
curve('trunk', [(-0.95, y, trunk_z), (0.95, y, trunk_z)], 0.028, RUNE)
branch = [(-0.55, y, trunk_z), (-0.3, y, 0.2), (0.3, y, 0.2), (0.55, y, trunk_z)]
curve('branch', branch, 0.028, RUNE)
for x, z in [(-0.85, trunk_z), (-0.55, trunk_z), (0.0, trunk_z), (0.55, trunk_z), (0.85, trunk_z), (-0.05, 0.2)]:
    sphere((x, y - 0.01, z), 0.075, NODE)

# The handle: wrapped in leather, a steel collar under the head and a pommel with a ring.
bpy.ops.mesh.primitive_cylinder_add(radius=0.15, depth=2.5, location=(0, 0, -1.75), vertices=48)
bpy.ops.object.shade_smooth()
keep(bpy.context.object, LEATHER)
for i in range(30):
    z = -0.72 - i * 0.079
    bpy.ops.mesh.primitive_torus_add(major_radius=0.15, minor_radius=0.048, location=(0, 0, z), rotation=(0.22, 0, 0), major_segments=48, minor_segments=12)
    bpy.ops.object.shade_smooth()
    keep(bpy.context.object, LEATHER)
bpy.ops.mesh.primitive_cylinder_add(radius=0.21, depth=0.18, location=(0, 0, -0.6), vertices=48)
bpy.ops.object.shade_smooth()
keep(bpy.context.object, STEEL)
bpy.ops.mesh.primitive_cylinder_add(radius=0.22, depth=0.22, location=(0, 0, -3.05), vertices=48)
bpy.ops.object.shade_smooth()
keep(bpy.context.object, STEEL)
bpy.ops.mesh.primitive_torus_add(major_radius=0.17, minor_radius=0.04, location=(0, 0, -3.36), rotation=(0, math.pi / 2, 0), major_segments=48, minor_segments=12)
bpy.ops.object.shade_smooth()
keep(bpy.context.object, STEEL)

# One rig: tilted, a little turned to show a side.
rig = bpy.data.objects.new('rig', None)
bpy.context.collection.objects.link(rig)
for o in parts:
    o.parent = rig
rig.location = (0, 0, 1.25)
rig.rotation_euler = (math.radians(4), math.radians(-24), math.radians(-18))

# Camera and light: a warm key, a cold rim from behind, and a soft fill.
cam_data = bpy.data.cameras.new('cam')
cam_data.lens = 70
cam = bpy.data.objects.new('cam', cam_data)
bpy.context.collection.objects.link(cam)
cam.location = (0.4, -11.5, 0.6)
direction = Vector((0, 0, 0.0)) - cam.location
cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam


def light(name, kind, loc, energy, color, size=2.0):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = color
    if kind == 'AREA':
        data.size = size
    o = bpy.data.objects.new(name, data)
    o.location = loc
    o.rotation_euler = (Vector((0, 0, 0)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(o)


light('key', 'AREA', (-4.5, -5.5, 5.0), 900, (1.0, 0.86, 0.72), 3.0)
light('rim', 'AREA', (4.0, 4.5, 3.5), 1400, (0.45, 0.7, 1.0), 2.5)
light('rim2', 'AREA', (-3.5, 4.0, -2.0), 600, (0.45, 0.7, 1.0), 2.5)
light('fill', 'AREA', (3.5, -6.0, -1.5), 220, (0.8, 0.85, 1.0), 4.0)

world = bpy.data.worlds.new('world')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.02, 0.025, 0.035, 1)
world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.6
scene.world = world

r = scene.render
r.engine = 'BLENDER_EEVEE'
r.resolution_x = SIZE
r.resolution_y = SIZE
r.film_transparent = True
r.image_settings.file_format = 'PNG'
r.image_settings.color_mode = 'RGBA'
r.filepath = OUT
scene.view_settings.view_transform = 'Standard'
scene.view_settings.look = 'None'
scene.eevee.taa_render_samples = 128
bpy.ops.render.render(write_still=True)
print('RENDERED', OUT)
